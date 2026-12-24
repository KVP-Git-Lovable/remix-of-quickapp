// What the console does, without Electron: the window, the folder pickers and
// the programs it starts are handed in, so all of this runs in tests.
//
// The controller keeps one picture of the state (the snapshot) and sends it to
// the window whenever something changed. The window never decides anything; it
// shows the snapshot and sends back what the user pressed.
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { backUp, backupDue } from "../core/backup.ts";
import { readPlan, readReport, readRunResults, TESTS_DIR } from "../core/cases.ts";
import type { Runner } from "../core/exec.ts";
import { Git } from "../core/git.ts";
import { readAppMap, type AppMap } from "../core/pages.ts";
import { RecordStore, RECORD_TYPES, type QaRecord, type RecordType } from "../core/records.ts";
import { looksLikeProject, normalise, SettingsStore, type Settings } from "../core/settings.ts";
import { affectsApp, buildCases } from "../core/view.ts";
import {
  EVENTS, type AnswerRequest, type CaseView, type CheckView, type ConsoleSnapshot, type DecideRequest, type ExportRequest,
  type FixView, type GateView, type ProjectView, type PushPreview, type PushRequest, type RecordView, type Result,
  type SearchRequest, type ToolsView,
} from "../shared/ipc.ts";

export interface ControllerPorts {
  app: { name: string; version: string; packaged: boolean };
  /** Where the record, the settings and nothing else are kept. Outside the project folder. */
  dataFolder: string;
  /** The project folder to start with when none is saved yet ("" to ask). */
  defaultProjectFolder: string;
  runner: Runner;
  /** Values that must never be shown or recorded; the runner takes them out of every text. */
  secrets: string[];
  send(channel: string, payload: unknown): void;
  pickFolder(title: string, startAt: string): Promise<string | null>;
  saveFile(suggestedName: string, content: string): Promise<string | null>;
  now?: () => Date;
}

const FETCH_EVERY_MS = 5 * 60_000;
const LOOK_EVERY_MS = 2 * 60_000;
const BACKUP_EVERY_MS = 30 * 60_000;

const NOT_READY: Result = { ok: false, message: "The project folder is not ready. Look at Settings." };

function emptyProject(settings: Settings, problem: string): ProjectView {
  return {
    ok: false, problem, folder: settings.projectFolder, branch: "", devBranch: settings.devBranch, mainBranch: settings.mainBranch,
    head: "", uncommitted: [], ahead: null, behind: null, fetchedAt: null, fetchProblem: "",
  };
}

export function toRecordView(record: QaRecord): RecordView {
  return {
    seq: record.seq, at: record.at, type: record.type, checkId: record.checkId ?? "", caseId: record.caseId ?? "",
    text: record.text, details: record.data ? JSON.stringify(record.data, null, 2) : "",
  };
}

export class ConsoleController {
  readonly ports: ControllerPorts;
  readonly store: RecordStore;
  readonly #settingsStore: SettingsStore;
  settings: Settings;
  project: ProjectView;
  cases: CaseView[] = [];
  appMap: AppMap = { routes: [], imports: new Map() };
  #planProblem = "";
  #tools: ToolsView = {
    testsprite: { found: false, setUp: false, credits: null, plan: "", problem: "" },
    claude: { found: false, signedIn: false, version: "", problem: "" },
  };
  #backup: ConsoleSnapshot["backup"];
  #busy = "";
  #notice: ConsoleSnapshot["notice"] = null;
  #fetchedAt = 0;
  #reading: Promise<void> | null = null;
  #timers: ReturnType<typeof setInterval>[] = [];
  #sendTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(ports: ControllerPorts) {
    this.ports = ports;
    this.#settingsStore = new SettingsStore(join(ports.dataFolder, "settings.json"));
    this.settings = this.#settingsStore.load({ projectFolder: ports.defaultProjectFolder });
    this.store = new RecordStore(join(ports.dataFolder, "records.jsonl"), () => ports.secrets);
    this.project = emptyProject(this.settings, "Not read yet.");
    this.#backup = { folder: this.settings.backupFolder, lastAt: this.store.memory().lastBackupAt, lastFile: "", problem: "" };
  }

  now(): Date {
    return this.ports.now?.() ?? new Date();
  }

  get repo(): string {
    return this.settings.projectFolder;
  }

  git(): Git {
    return new Git(this.ports.runner, this.repo);
  }

  /** The server's copy of the main branch, as git names it. */
  get mainRef(): string {
    return `${this.settings.remote}/${this.settings.mainBranch}`;
  }

  async init(): Promise<void> {
    await this.refresh(true);
    this.#runBackup(false);
    this.#timers.push(
      setInterval(() => { void this.refresh(Date.now() - this.#fetchedAt > FETCH_EVERY_MS); }, LOOK_EVERY_MS),
      setInterval(() => this.#runBackup(false), BACKUP_EVERY_MS),
    );
    for (const timer of this.#timers) timer.unref?.();
  }

  dispose(): void {
    for (const timer of this.#timers) clearInterval(timer);
    this.#timers = [];
    if (this.#sendTimer) clearTimeout(this.#sendTimer);
  }

  /** Called when the console closes: stops everything it started. */
  async shutDown(): Promise<void> {
    this.dispose();
  }

  // --- the picture of the state ------------------------------------------------

  getSnapshot(): ConsoleSnapshot {
    return {
      app: { ...this.ports.app, dataFolder: this.ports.dataFolder },
      settings: { ...this.settings },
      project: this.project,
      tools: this.#tools,
      cases: this.cases,
      planProblem: this.#planProblem,
      check: this.checkView(),
      fix: this.fixView(),
      gate: this.gateView(),
      records: { count: this.store.count, file: this.store.file, unreadable: this.store.unreadable },
      backup: this.settings.backupFolder || this.store.count === 0
        ? this.#backup
        : { ...this.#backup, problem: "No backup folder is chosen yet: the record exists in one place only." },
      busy: this.#busy,
      notice: this.#notice,
    };
  }

  /** Sends the current state to the window, at most a few times a second. */
  changed(): void {
    if (this.#sendTimer) return;
    this.#sendTimer = setTimeout(() => {
      this.#sendTimer = null;
      this.ports.send(EVENTS.snapshot, this.getSnapshot());
    }, 150);
    this.#sendTimer.unref?.();
  }

  setBusy(text: string): void {
    this.#busy = text;
    this.changed();
  }

  notify(tone: "ok" | "warn" | "bad", text: string): void {
    this.#notice = { tone, text };
    this.changed();
  }

  setTools(tools: ToolsView): void {
    this.#tools = tools;
    this.changed();
  }

  get tools(): ToolsView {
    return this.#tools;
  }

  // The parts later sections fill in. ---------------------------------------------
  checkView(): CheckView | null { return null; }
  fixView(): FixView | null { return null; }
  gateView(): GateView {
    return { open: false, blockers: ["The check is not part of this version yet."], declined: [], ignored: [], passed: 0, total: this.cases.length };
  }

  // --- reading the project folder ------------------------------------------------

  /** Reads the cases and the state of the project folder again. `fetch` also asks the server copy. */
  async refresh(fetch: boolean): Promise<Result> {
    if (!this.#reading) {
      this.#reading = this.#read(fetch).finally(() => { this.#reading = null; });
    }
    await this.#reading;
    this.changed();
    return this.project.ok ? { ok: true } : { ok: false, message: this.project.problem };
  }

  async #read(fetch: boolean): Promise<void> {
    const settings = this.settings;
    const looks = looksLikeProject(settings.projectFolder);
    if (!looks.ok) {
      this.project = emptyProject(settings, looks.problem);
      this.cases = [];
      this.#planProblem = looks.problem;
      return;
    }
    const git = this.git();
    let project = emptyProject(settings, "");
    try {
      if (!(await git.isRepository())) throw new Error(`${settings.projectFolder} is not a git repository.`);
      const branch = await git.currentBranch();
      const head = await git.head();
      const changes = await git.changes();
      const uncommitted = changes.map((change) => change.path).filter(affectsApp);
      const devBranch = settings.devBranch || branch;
      let fetchProblem = "";
      if (fetch) {
        const fetched = await git.fetch(settings.remote);
        this.#fetchedAt = Date.now();
        if (!fetched.ok) fetchProblem = `The server copy could not be asked (${fetched.message || "no answer"}). The numbers below may be old.`;
      }
      let ahead: number | null = null;
      let behind: number | null = null;
      let problem = "";
      if ((await git.resolve(this.mainRef)) === null) {
        problem = `The main branch "${settings.mainBranch}" is not known on ${settings.remote}. Check its name in Settings.`;
      } else {
        ahead = await git.countAhead(this.mainRef, "HEAD");
        behind = await git.countAhead("HEAD", this.mainRef);
      }
      if (!problem && branch === settings.mainBranch) {
        problem = `The project folder is on the main branch (${branch}). Development code belongs on its own branch: switch the folder to it.`;
      } else if (!problem && branch !== devBranch) {
        problem = `The project folder is on branch "${branch}", but the development branch is "${devBranch}". Switch the folder, or change the branch in Settings.`;
      }
      project = {
        ok: problem === "", problem, folder: settings.projectFolder, branch, devBranch, mainBranch: settings.mainBranch, head,
        uncommitted, ahead, behind, fetchedAt: this.#fetchedAt ? new Date(this.#fetchedAt).toISOString() : null, fetchProblem,
      };
    } catch (error) {
      project = emptyProject(settings, error instanceof Error ? error.message : String(error));
    }
    this.project = project;
    this.readCases();
  }

  /** Reads TestSprite's files and the record again and rebuilds the list of cases. */
  readCases(): void {
    const repo = this.repo;
    if (!existsSync(join(repo, TESTS_DIR))) {
      this.cases = [];
      this.#planProblem = `There is no ${TESTS_DIR} folder in the project yet.`;
      return;
    }
    const plan = readPlan(repo);
    this.#planProblem = plan.problem;
    try {
      this.appMap = readAppMap(repo);
    } catch {
      this.appMap = { routes: [], imports: new Map() };
    }
    this.cases = buildCases({
      plan: plan.cases,
      routes: this.appMap.routes,
      memory: this.store.memory(),
      runResults: readRunResults(repo),
      report: readReport(repo),
      head: this.project.head,
      appChanged: this.project.uncommitted.length > 0,
    });
  }

  // --- settings ------------------------------------------------------------------

  async chooseFolder(kind: "project" | "backup"): Promise<Result> {
    const title = kind === "project" ? "Choose the QuickApp project folder" : "Choose the folder for the daily copy of the record";
    const startAt = kind === "project" ? this.settings.projectFolder : this.settings.backupFolder;
    const folder = await this.ports.pickFolder(title, startAt);
    if (!folder) return { ok: false, message: "No folder was chosen." };
    return this.saveSettings(kind === "project" ? { projectFolder: folder } : { backupFolder: folder });
  }

  async saveSettings(change: Partial<Settings>): Promise<Result> {
    if (this.isWorking()) return { ok: false, message: "Settings cannot be changed while a check or a fix is running." };
    if (change.projectFolder !== undefined && change.projectFolder !== "") {
      const looks = looksLikeProject(change.projectFolder);
      if (!looks.ok) return { ok: false, message: looks.problem };
    }
    if (change.backupFolder !== undefined && change.backupFolder !== "") {
      if (!existsSync(change.backupFolder) || !statSync(change.backupFolder).isDirectory()) {
        return { ok: false, message: `The folder ${change.backupFolder} does not exist.` };
      }
    }
    const next = normalise({ ...this.settings, ...change }, this.settings);
    for (const key of ["mainBranch", "devBranch", "remote"] as const) {
      if (change[key] !== undefined && next[key] !== change[key]) {
        return { ok: false, message: `"${change[key]}" is not a usable name for ${key === "remote" ? "the server copy" : "a branch"}.` };
      }
    }
    const before = this.settings;
    this.settings = next;
    this.#settingsStore.save(next);
    this.#backup = { ...this.#backup, folder: next.backupFolder, problem: "" };
    const changedKeys = (Object.keys(next) as (keyof Settings)[]).filter((key) => next[key] !== before[key]);
    if (changedKeys.length > 0) {
      this.store.append({
        type: "settings",
        text: `Settings changed: ${changedKeys.map((key) => `${key} is now "${next[key]}"`).join("; ")}.`,
        data: { changed: Object.fromEntries(changedKeys.map((key) => [key, { from: before[key], to: next[key] }])) },
      });
    }
    await this.refresh(true);
    if (changedKeys.includes("backupFolder")) this.#runBackup(true);
    return { ok: true };
  }

  /** True while something runs that the settings must not change under. */
  isWorking(): boolean {
    return false;
  }

  // --- the record and its daily copy ---------------------------------------------

  backupNow(): Result {
    const result = this.#runBackup(true);
    return result.ok ? { ok: true } : { ok: false, message: result.message };
  }

  #runBackup(force: boolean): { ok: boolean; message: string } {
    const folder = this.settings.backupFolder;
    if (!folder) {
      this.#backup = { ...this.#backup, folder: "", problem: "" };
      this.changed();
      return { ok: false, message: "No backup folder is chosen yet." };
    }
    const now = this.now();
    if (!force && !backupDue(this.store.file, folder, now)) return { ok: true, message: "" };
    const result = backUp(this.store.file, folder, now);
    if (result.ok) {
      // Written first, then copied once more, so the copy holds the line that tells about it.
      const first = this.store.memory().lastBackupAt;
      const today = now.toISOString().slice(0, 10);
      if (!first || first.slice(0, 10) !== today || force) {
        this.store.append({ type: "backup", text: `The record was copied to ${result.file}.`, data: { ok: true, file: result.file } });
        backUp(this.store.file, folder, now);
      }
      this.#backup = { folder, lastAt: now.toISOString(), lastFile: result.file, problem: "" };
    } else {
      this.#backup = { ...this.#backup, folder, problem: result.message };
    }
    this.changed();
    return result;
  }

  searchRecords(request: SearchRequest): RecordView[] {
    const types = request.types.filter((type): type is RecordType => (RECORD_TYPES as readonly string[]).includes(type));
    return this.store.search({ text: request.text, types, caseId: request.caseId || undefined, limit: request.limit }).map(toRecordView);
  }

  // --- requests that later sections answer ------------------------------------------
  async exportRecords(_request: ExportRequest): Promise<Result<{ file: string }>> { return { ok: false, message: "Not part of this version yet." }; }
  async runCheck(): Promise<Result> { return this.project.ok ? { ok: false, message: "Not part of this version yet." } : NOT_READY; }
  async answerCheck(_answer: AnswerRequest): Promise<Result> { return { ok: false, message: "No check is asking anything." }; }
  async stopCheck(): Promise<Result> { return { ok: false, message: "No check is running." }; }
  async setUpTestSprite(): Promise<Result> { return { ok: false, message: "Not part of this version yet." }; }
  async decide(_request: DecideRequest): Promise<Result> { return { ok: false, message: "Not part of this version yet." }; }
  async answerFix(_answer: AnswerRequest): Promise<Result> { return { ok: false, message: "No fix is waiting for an answer." }; }
  async previewPush(): Promise<PushPreview> {
    return { ok: false, problem: "Not part of this version yet.", from: "", to: "", head: "", commits: [], stat: "", declined: [], consequences: [] };
  }
  async confirmPush(_request: PushRequest): Promise<Result> { return { ok: false, message: "Not part of this version yet." }; }
}
