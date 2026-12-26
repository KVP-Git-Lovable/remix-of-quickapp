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
import { ClaudeCode, type ClaudePort, type ClaudeState } from "../core/claude.ts";
import type { Runner } from "../core/exec.ts";
import { computeGate } from "../core/gate.ts";
import { Git } from "../core/git.ts";
import { readAppMap, type AppMap } from "../core/pages.ts";
import { ReadonlyBuild, type ReadonlyPort } from "../core/readonly.ts";
import { RecordStore, RECORD_TYPES, toCsv, toJson, type QaRecord, type RecordType } from "../core/records.ts";
import { looksLikeProject, normalise, SettingsStore, type Settings } from "../core/settings.ts";
import { TestSprite, type TestSpriteAccount, type TestSpritePort } from "../core/testsprite.ts";
import { affectsApp, buildCases } from "../core/view.ts";
import {
  EVENTS, type AnswerRequest, type CaseView, type CheckView, type ConsoleSnapshot, type DecideRequest, type ExportRequest,
  type FixView, type GateView, type ProjectView, type PushPreview, type PushRequest, type RecordView, type Result,
  type SearchRequest, type ToolsView,
} from "../shared/ipc.ts";
import { CheckRun } from "./check.ts";
import { fixablePath, FixRun } from "./fix.ts";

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
  /** Stand-ins for the outside programs (tests). The real ones are made when these are left out. */
  testsprite?: (repo: string) => TestSpritePort;
  readonly?: (repo: string) => ReadonlyPort;
  claude?: ClaudePort;
}

const FETCH_EVERY_MS = 5 * 60_000;
const LOOK_EVERY_MS = 2 * 60_000;
const BACKUP_EVERY_MS = 30 * 60_000;

const NOT_READY = { ok: false as const, message: "The project folder is not ready. Look at Settings." };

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
  #outside: { repo: string; testsprite: TestSpritePort; readonly: ReadonlyPort } | null = null;
  readonly claude: ClaudePort;
  #check: CheckRun | null = null;
  #fix: FixRun | null = null;
  #settingUp = false;
  #pushing = false;

  constructor(ports: ControllerPorts) {
    this.ports = ports;
    this.#settingsStore = new SettingsStore(join(ports.dataFolder, "settings.json"));
    this.settings = this.#settingsStore.load({ projectFolder: ports.defaultProjectFolder });
    this.store = new RecordStore(join(ports.dataFolder, "records.jsonl"), () => ports.secrets);
    this.project = emptyProject(this.settings, "Not read yet.");
    this.#backup = { folder: this.settings.backupFolder, lastAt: this.store.memory().lastBackupAt, lastFile: "", problem: "" };
    this.claude = ports.claude ?? new ClaudeCode(ports.runner, () => this.repo);
  }

  /** TestSprite and the read-only build, for the project folder as it is set now. */
  #outsideNow(): { repo: string; testsprite: TestSpritePort; readonly: ReadonlyPort } {
    if (!this.#outside || this.#outside.repo !== this.repo) {
      const repo = this.repo;
      this.#outside = {
        repo,
        testsprite: this.ports.testsprite?.(repo) ?? new TestSprite({ repo, runner: this.ports.runner, secrets: this.ports.secrets }),
        readonly: this.ports.readonly?.(repo) ?? new ReadonlyBuild({ repo, runner: this.ports.runner, secrets: () => this.ports.secrets }),
      };
    }
    return this.#outside;
  }

  get testsprite(): TestSpritePort {
    return this.#outsideNow().testsprite;
  }

  get readonly(): ReadonlyPort {
    return this.#outsideNow().readonly;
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
    await this.#resumeFix();
    void this.refreshTools(true);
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
    await this.#check?.stop();
    await this.#fix?.close();
    if (this.#outside) {
      this.#outside.testsprite.stop();
      await this.#outside.readonly.stop().catch(() => {});
    }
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
      needsCheck: this.needsCheck(),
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

  // --- TestSprite and Claude Code ---------------------------------------------------

  /** Looks again at whether TestSprite and Claude Code can be used. `account` also asks TestSprite for the credits (free). */
  async refreshTools(account: boolean): Promise<void> {
    if (!this.project.folder || !looksLikeProject(this.repo).ok) return;
    const state = this.testsprite.state();
    this.#tools = { ...this.#tools, testsprite: { ...this.#tools.testsprite, found: state.found, setUp: state.setUp, problem: state.problem } };
    this.changed();
    const waiting: Promise<unknown>[] = [this.refreshClaude()];
    if (account && state.found) waiting.push(this.testsprite.account().then((answer) => this.noteAccount(answer)));
    await Promise.all(waiting);
  }

  async refreshClaude(): Promise<ClaudeState> {
    const state = await this.claude.state();
    this.#tools = { ...this.#tools, claude: state };
    this.changed();
    return state;
  }

  /** Keeps what TestSprite said about the account: the plan and the credits left. */
  noteAccount(account: TestSpriteAccount): void {
    const state = this.testsprite.state();
    this.#tools = {
      ...this.#tools,
      testsprite: {
        found: state.found, setUp: state.setUp,
        credits: account.credits ?? this.#tools.testsprite.credits, plan: account.plan || this.#tools.testsprite.plan,
        problem: state.problem || account.problem,
      },
    };
    this.changed();
  }

  async setUpTestSprite(): Promise<Result> {
    if (!this.project.folder || !looksLikeProject(this.repo).ok) return NOT_READY;
    if (this.#settingUp) return { ok: false, message: "TestSprite's page is already open: finish there first." };
    if (!this.testsprite.state().found) return { ok: false, message: this.testsprite.state().problem };
    this.#settingUp = true;
    this.setBusy("Waiting for you on TestSprite's own page (in the browser)...");
    try {
      const done = await this.testsprite.setUp(() => {});
      this.store.append({ type: "note", text: done.ok ? "TestSprite was set up for this folder." : `TestSprite's set-up did not finish: ${done.message}` });
      await this.refreshTools(false);
      return done.ok ? { ok: true } : { ok: false, message: done.message };
    } finally {
      this.#settingUp = false;
      this.setBusy("");
    }
  }

  // --- the check ---------------------------------------------------------------------

  checkView(): CheckView | null {
    return this.#check?.view ?? null;
  }

  /** Why a check is due: the development branch has commits the main branch lacks and they were not checked. */
  needsCheck(): string {
    const project = this.project;
    if (!project.ok || this.#check?.active) return "";
    const ahead = project.ahead ?? 0;
    if (ahead === 0 && project.uncommitted.length === 0) return "";
    const last = this.store.memory().lastFinished;
    if (ahead > 0 && (!last || last.head !== project.head)) {
      return `${project.devBranch} has ${ahead} commit${ahead === 1 ? "" : "s"} that ${project.mainBranch} does not have, and ${last ? "the newest of them has not been checked" : "they have not been checked"}.`;
    }
    if (project.uncommitted.length > 0) return "Files of the app changed since the last commit. A check tests them as they are; the final Approve needs them committed.";
    return "";
  }

  async runCheck(): Promise<Result> {
    if (this.isWorking()) return { ok: false, message: "A check or a fix is already under way." };
    await this.refresh(true);
    if (!this.project.ok) return { ok: false, message: this.project.problem || NOT_READY.message };
    const check = new CheckRun(this);
    this.#check = check;
    this.#notice = null;
    this.changed();
    void check.run();
    return { ok: true };
  }

  async answerCheck(answer: AnswerRequest): Promise<Result> {
    if (!this.#check?.active) return { ok: false, message: "No check is asking anything." };
    return this.#check.answer(answer);
  }

  async stopCheck(): Promise<Result> {
    if (!this.#check?.active) return { ok: false, message: "No check is running." };
    await this.#check.stop();
    return { ok: true };
  }

  get checkActive(): boolean {
    return this.#check?.active === true;
  }

  // --- decisions and fixes -------------------------------------------------------------

  fixView(): FixView | null {
    return this.#fix?.view ?? null;
  }

  get fixActive(): boolean {
    return this.#fix?.active === true;
  }

  /** Approve, Decline, Ignore or Un-ignore for one case. Nothing here happens without the user's press. */
  async decide(request: DecideRequest): Promise<Result> {
    const item = this.cases.find((candidate) => candidate.id === request.caseId);
    if (!item) return { ok: false, message: `${request.caseId} is not one of the cases.` };
    if (this.checkActive) return { ok: false, message: "A check is running. Decide when it has ended." };
    if (this.#fix?.caseId === item.id) return { ok: false, message: `A fix for ${item.id} is open. Finish it on the Fix screen first.` };
    const write = (text: string) => {
      this.store.append({
        type: "decision", caseId: item.id, checkId: this.store.memory().lastCheck?.id ?? "", text,
        data: { decision: request.decision, note: request.note, status: item.status, reason: item.reason, head: this.project.head, title: item.title },
      });
      this.readCases();
      this.changed();
    };
    if (request.decision === "unignore") {
      if (item.decision !== "ignored") return { ok: false, message: `${item.id} is not ignored.` };
      write(`${item.id} is no longer ignored: it runs in the next check and is raised again when it does not pass.`);
      return { ok: true };
    }
    if (item.decision === "ignored") return { ok: false, message: `${item.id} is ignored. Un-ignore it first.` };
    if (item.status !== "failed" && item.status !== "blocked") return { ok: false, message: "Only a case that failed or could not run needs a decision." };
    const note = request.note ? ` Note: ${request.note}` : "";
    if (request.decision === "decline") {
      write(`${item.id} was declined: nothing is changed now, and it is shown again in the next check.${note}`);
      return { ok: true };
    }
    if (request.decision === "ignore") {
      write(`${item.id} is ignored: accepted as it is, not run and not raised again until it is un-ignored.${note}`);
      return { ok: true };
    }
    // Approve: the one way a fix starts.
    if (this.isWorking()) return { ok: false, message: "A check or another fix is under way. One at a time." };
    await this.refresh(false);
    if (!this.project.ok) return { ok: false, message: this.project.problem || NOT_READY.message };
    if (this.project.uncommitted.length > 0) {
      return { ok: false, message: `The project folder has changes that are not committed (${this.project.uncommitted.slice(0, 5).join(", ")}). A fix starts from committed code, so that its commit holds only the fix.` };
    }
    const claude = await this.refreshClaude();
    if (!claude.found || !claude.signedIn) return { ok: false, message: claude.problem || "Claude Code is not ready." };
    const current = this.cases.find((candidate) => candidate.id === item.id) ?? item;
    write(`A fix for ${item.id} was approved.${note}`);
    const fix = new FixRun(this, current);
    this.#fix = fix;
    this.#notice = null;
    this.changed();
    void fix.run();
    return { ok: true };
  }

  async answerFix(answer: AnswerRequest): Promise<Result> {
    if (!this.#fix?.active) return { ok: false, message: "No fix is waiting for an answer." };
    return this.#fix.answer(answer);
  }

  /** Called by a fix when it is over (accepted, discarded, or the console is closing). */
  async fixEnded(fix: FixRun): Promise<void> {
    try {
      await this.refresh(false);
    } finally {
      if (this.#fix === fix) this.#fix = null;
      this.changed();
    }
  }

  /** A fix that was open when the console was closed is taken up again where the user can judge it. */
  async #resumeFix(): Promise<void> {
    const open = this.store.memory().openFix;
    if (!open || this.#fix || !this.project.ok) return;
    const changed = (await this.git().changes()).map((change) => change.path);
    if (!open.files.some((file) => changed.includes(file))) {
      this.store.append({
        type: "fix_discarded", caseId: open.caseId, checkId: open.fixId,
        text: `The fix for ${open.caseId} was open when the console was closed; its changes are no longer in the project folder, so it is closed without a commit.`,
        data: { fixId: open.fixId, reason: "The console was closed while the fix was open, and its changes were not in the folder afterwards.", rounds: open.round, files: open.files },
      });
      this.readCases();
      return;
    }
    const item = this.cases.find((candidate) => candidate.id === open.caseId);
    if (!item) return;
    const fix = new FixRun(this, item, open).resumeWith(open.files);
    this.#fix = fix;
    void fix.run();
  }

  // --- the final Approve -------------------------------------------------------------------

  gateView(): GateView {
    return computeGate({
      project: this.project, cases: this.cases, memory: this.store.memory(),
      checkRunning: this.checkActive, fixOpenFor: this.#fix?.caseId ?? "",
    });
  }

  /** What a push to the main branch sets off besides moving the branch, worked out from the code that would be pushed. */
  async #consequences(files: string[], from: string): Promise<string[]> {
    const git = this.git();
    const main = this.settings.mainBranch;
    const result = [
      `Branch ${main} on ${this.settings.remote} moves from ${from.slice(0, 8)} to ${this.project.head.slice(0, 8)}. It is a plain push: nothing on the server is overwritten, and git refuses it if ${main} changed there in the meantime.`,
    ];
    const now = (await git.list("HEAD", ".github/workflows")).map((path) => path.split("/").pop() ?? path);
    const before = (await git.list(this.mainRef, ".github/workflows")).map((path) => path.split("/").pop() ?? path);
    if (now.length > 0) {
      result.push(`GitHub: this code has ${now.length} workflow ${now.length === 1 ? "file" : "files"} (${now.slice(0, 8).join(", ")}). Those set to run on a push to ${main} start by themselves.`);
    } else if (before.length > 0) {
      result.push(`GitHub: this code has no workflow files, so the push starts no GitHub Actions run. It removes the ${before.length} that ${main} has now (${before.slice(0, 8).join(", ")}).`);
    } else {
      result.push("GitHub: neither this code nor the main branch has workflow files, so the push starts no GitHub Actions run.");
    }
    const functions = files.filter((file) => file.startsWith("supabase/functions/"));
    result.push(`Lovable: if ${main} is the branch Lovable is connected to (the console cannot see that), the push deploys every function in supabase/functions to the live project. ${functions.length === 0 ? "This push changes none of them." : `This push changes ${functions.length} ${functions.length === 1 ? "file" : "files"} there (${functions.slice(0, 5).join(", ")}${functions.length > 5 ? " and more" : ""}).`} Lovable also takes the app's code from that branch for the next publish.`);
    const migrations = files.filter((file) => file.startsWith("supabase/migrations/") || file.startsWith("supabase/staging-sync/") || file.startsWith("supabase/live-fixes/"));
    result.push(migrations.length === 0
      ? "Database: this push holds no migration or database file. A push never changes the live database."
      : `Database: ${migrations.length} database ${migrations.length === 1 ? "file is" : "files are"} in this push (${migrations.slice(0, 5).join(", ")}${migrations.length > 5 ? " and more" : ""}). A push does not apply them: that stays a step by hand.`);
    const connector = files.filter((file) => file.startsWith("tally-agent/")).length;
    if (connector > 0) result.push(`Tally connector: ${connector} ${connector === 1 ? "file" : "files"} of the connector change. Installed connectors change only when a new installer is built and uploaded.`);
    result.push("Not pushed: anything that is not committed, such as files TestSprite generated in testsprite_tests during a run.");
    return result;
  }

  /** Asks the server copy again and shows exactly what the final Approve would push. Pushes nothing. */
  async previewPush(): Promise<PushPreview> {
    const empty: PushPreview = { ok: false, problem: "", from: "", to: "", head: "", commits: [], stat: "", declined: [], consequences: [] };
    if (this.checkActive || this.fixActive) return { ...empty, problem: "A check or a fix is under way." };
    await this.refresh(true);
    const gate = this.gateView();
    if (this.project.fetchProblem) return { ...empty, problem: this.project.fetchProblem.replace(" The numbers below may be old.", "") + " Nothing is pushed without knowing what the server has." };
    if (!gate.open) return { ...empty, problem: gate.blockers.join(" ") };
    try {
      const git = this.git();
      const from = (await git.resolve(this.mainRef)) ?? "";
      const files = await git.changedFiles(this.mainRef, "HEAD");
      return {
        ok: true, problem: "",
        from: `${this.project.branch} (this PC)`, to: `${this.settings.mainBranch} on ${this.settings.remote}`, head: this.project.head,
        commits: await git.commitsBetween(this.mainRef, "HEAD"),
        stat: await git.diffStat(this.mainRef, "HEAD"),
        declined: gate.declined,
        consequences: await this.#consequences(files, from),
      };
    } catch (error) {
      return { ...empty, problem: error instanceof Error ? error.message : String(error) };
    }
  }

  /** The final Approve, after the user confirmed the preview: pushes the checked commit to the main branch. */
  async confirmPush(request: PushRequest): Promise<Result> {
    if (this.#pushing) return { ok: false, message: "A push is already under way." };
    if (this.isWorking()) return { ok: false, message: "A check or a fix is under way." };
    this.#pushing = true;
    this.setBusy(`Pushing to ${this.settings.mainBranch}...`);
    try {
      await this.refresh(true);
      if (this.project.fetchProblem) return { ok: false, message: "The server copy could not be asked, so nothing was pushed." };
      const gate = this.gateView();
      if (!gate.open) return { ok: false, message: `Nothing was pushed. ${gate.blockers.join(" ")}` };
      const head = this.project.head;
      if (request.head !== head) return { ok: false, message: "The code changed since you looked at what would be pushed. Nothing was pushed: look again." };
      if (gate.declined.length > 0 && !request.confirmDeclined) {
        return { ok: false, message: `Nothing was pushed: confirm the ${gate.declined.length} declined ${gate.declined.length === 1 ? "case" : "cases"} first.` };
      }
      const git = this.git();
      const from = (await git.resolve(this.mainRef)) ?? "";
      if (!(await git.isAncestor(this.mainRef, head))) return { ok: false, message: `Nothing was pushed: ${this.settings.mainBranch} has commits this code lacks.` };
      const commits = await git.commitsBetween(this.mainRef, head);
      const pushed = await git.push(this.settings.remote, head, this.settings.mainBranch);
      const data = {
        ok: pushed.ok, head, from, branch: this.settings.mainBranch, remote: this.settings.remote, devBranch: this.project.branch,
        commits: commits.map((commit) => ({ sha: commit.sha, subject: commit.subject })), checkId: this.store.memory().lastFinished?.id ?? "",
        declined: gate.declined.map((item) => item.id), ignored: gate.ignored.map((item) => item.id), passed: gate.passed, answer: pushed.message,
      };
      if (!pushed.ok) {
        this.store.append({ type: "push", text: `The push to ${this.settings.mainBranch} did not work: ${pushed.message.split(/\r?\n/).pop() ?? "no answer"}`, data });
        return { ok: false, message: `The push did not work. git said: ${pushed.message || "nothing"}` };
      }
      this.store.append({
        type: "push",
        text: `${commits.length} ${commits.length === 1 ? "commit was" : "commits were"} pushed to ${this.settings.mainBranch} (now at ${head.slice(0, 8)}). ${gate.passed} cases passed${gate.declined.length > 0 ? `, ${gate.declined.length} declined (${gate.declined.map((item) => item.id).join(", ")})` : ""}${gate.ignored.length > 0 ? `, ${gate.ignored.length} ignored` : ""}.`,
        data,
      });
      await this.refresh(true);
      this.#runBackup(true);
      this.notify("ok", `Pushed: ${this.settings.mainBranch} is now at ${head.slice(0, 8)}.`);
      return { ok: true };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    } finally {
      this.#pushing = false;
      this.setBusy("");
    }
  }

  /** Saves the records that fit a search as a file the user chooses. */
  async exportRecords(request: ExportRequest): Promise<Result<{ file: string }>> {
    const types = request.types.filter((type): type is RecordType => (RECORD_TYPES as readonly string[]).includes(type));
    const records = this.store.search({ text: request.text, types, caseId: request.caseId || undefined, limit: 5_000 });
    if (records.length === 0) return { ok: false, message: "No record fits this search, so there is nothing to save." };
    const day = this.now().toISOString().slice(0, 10);
    const content = request.format === "csv" ? toCsv(records) : toJson(records);
    const file = await this.ports.saveFile(`qa-console-records-${day}.${request.format}`, content);
    if (!file) return { ok: false, message: "No file was chosen." };
    return { ok: true, file };
  }

  // --- reading the project folder ------------------------------------------------

  /** Reads the cases and the state of the project folder again. `fetch` also asks the server copy. */
  async refresh(fetch: boolean, tools = false): Promise<Result> {
    if (tools) void this.refreshTools(true);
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
      map: this.appMap,
      fixable: fixablePath,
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
    return this.checkActive || this.#settingUp || this.fixActive || this.#pushing;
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

}
