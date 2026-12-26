// The contract between the main process and the window.
//
// Everything that crosses this boundary is listed here. Nothing in it is a
// credential: the TestSprite key, the test sign-in and git's own sign-in never
// leave the programs that hold them, and none of them is part of a snapshot.

/** Requests: window -> main, each answered once. */
export const CHANNELS = {
  getSnapshot: "qac:get-snapshot",
  refresh: "qac:refresh",
  chooseFolder: "qac:choose-folder",
  saveSettings: "qac:save-settings",
  backupNow: "qac:backup-now",
  searchRecords: "qac:search-records",
  exportRecords: "qac:export-records",
  runCheck: "qac:run-check",
  answerCheck: "qac:answer-check",
  stopCheck: "qac:stop-check",
  setUpTestSprite: "qac:set-up-testsprite",
  decide: "qac:decide",
  answerFix: "qac:answer-fix",
  previewPush: "qac:preview-push",
  confirmPush: "qac:confirm-push",
} as const;

/** Notifications: main -> window. */
export const EVENTS = {
  snapshot: "qac:snapshot",
} as const;

export type CaseStatus = "passed" | "failed" | "blocked" | "not_run";

/** The files behind one page a case covers: where a fix for it would most likely be made. */
export interface CodeView {
  page: string;
  /** The file the page is written in ("" when it could not be found). */
  file: string;
  /** Parts of the page that few other pages use; `pages` is how many pages use the part. */
  parts: { path: string; pages: number }[];
  more: number;
}

export interface CaseView {
  id: string;
  title: string;
  /** The part of the app the case belongs to (TestSprite's own grouping). */
  area: string;
  priority: string;
  /** What the case is for, in TestSprite's words. */
  description: string;
  /** What the case does, step by step. */
  does: string[];
  /** What it expects to see. */
  expects: string[];
  /** The pages of the app it covers. */
  pages: string[];
  /** The files behind those pages, read from the app's code. */
  code: CodeView[];
  status: CaseStatus;
  /** Where the status comes from: a check of this console, TestSprite's last run, the written report. */
  source: "console" | "testsprite" | "report" | "none";
  lastRunAt: string | null;
  /** Why it failed or could not run. */
  reason: string;
  /** TestSprite's own page for the run, when there is one. */
  link: string;
  /** True when the result is for exactly the code the project folder has now. */
  current: boolean;
  decision: "ignored" | "declined" | null;
  decisionAt: string | null;
  decisionNote: string;
  fixes: { at: string; commit: string; summary: string; files: string[] }[];
  /** How many fixes for this case were discarded. */
  discarded: number;
  /** For a case TestSprite generated for a feature: the description it came from. */
  generatedFor: string;
}

export interface Settings {
  projectFolder: string;
  mainBranch: string;
  devBranch: string;
  remote: string;
  backupFolder: string;
}

export interface ProjectView {
  ok: boolean;
  problem: string;
  folder: string;
  /** The branch the folder is on. */
  branch: string;
  /** The branch the console treats as development ("" until known). */
  devBranch: string;
  mainBranch: string;
  head: string;
  /** Files of the app that differ from the last commit. */
  uncommitted: string[];
  /** Commits the development branch has that the main branch lacks; null when not known. */
  ahead: number | null;
  /** Commits the main branch has that the development branch lacks. */
  behind: number | null;
  /** When the server copy was last asked. */
  fetchedAt: string | null;
  fetchProblem: string;
}

export interface ToolsView {
  testsprite: {
    /** The TestSprite connection Claude Code has for this folder was found. */
    found: boolean;
    /** TestSprite has its settings for this folder (made once, on its own page). */
    setUp: boolean;
    credits: number | null;
    plan: string;
    problem: string;
  };
  claude: { found: boolean; signedIn: boolean; version: string; problem: string };
}

export type StepKey = "free" | "readonly" | "existing" | "feature" | "pages";
export type StepState = "waiting" | "running" | "ok" | "failed" | "skipped" | "asking";

export interface StepView {
  key: StepKey;
  title: string;
  state: StepState;
  summary: string;
  items: { name: string; ok: boolean | null; detail: string }[];
  /** The last lines the step's programs printed. */
  lines: string[];
}

export interface Question {
  /** What is being asked; the answer names one of the options. */
  kind: string;
  title: string;
  text: string;
  options: { id: string; label: string; primary?: boolean; danger?: boolean }[];
  /** When set, a text box is shown and its content is sent with the answer. */
  textLabel?: string;
  /** When set, the areas can be ticked and the ticked ones are sent with the answer. */
  areas?: { name: string; cases: number; selected: boolean }[];
}

export interface AffectedView {
  changedFiles: number;
  wholeApp: string[];
  pages: { path: string; component: string; because: string[]; cases: string[] }[];
  other: { label: string; files: string[] }[];
}

export interface CheckView {
  id: string;
  startedAt: string;
  finishedAt: string | null;
  state: "running" | "asking" | "finished" | "stopped" | "failed";
  /** The commit that was checked. */
  head: string;
  steps: StepView[];
  question: Question | null;
  pages: AffectedView | null;
  summary: string;
}

export interface FixFile { path: string; kind: string; before: string; after: string }

export interface FixView {
  caseId: string;
  title: string;
  round: number;
  maxRounds: number;
  state: "working" | "asking" | "review" | "failed";
  /** What is happening now, in a sentence. */
  stage: string;
  /** What Claude Code said it changed and why. */
  explanation: string;
  files: FixFile[];
  results: { caseId: string; title: string; status: CaseStatus; reason: string }[];
  problem: string;
  canRetry: boolean;
  question: Question | null;
  lines: string[];
}

export interface GateView {
  /** True when the final Approve may be pressed. */
  open: boolean;
  /** What still stands in the way, each in a sentence. */
  blockers: string[];
  declined: { id: string; title: string }[];
  ignored: { id: string; title: string }[];
  passed: number;
  total: number;
}

export interface CommitView { sha: string; subject: string; author: string; date: string }

export interface PushPreview {
  ok: boolean;
  problem: string;
  from: string;
  to: string;
  head: string;
  commits: CommitView[];
  /** git's own summary of the files that change. */
  stat: string;
  declined: { id: string; title: string }[];
  /** What the push sets off besides updating the branch. */
  consequences: string[];
}

export interface RecordView {
  seq: number;
  at: string;
  type: string;
  checkId: string;
  caseId: string;
  text: string;
  details: string;
}

export interface ConsoleSnapshot {
  app: { name: string; version: string; packaged: boolean; dataFolder: string };
  settings: Settings;
  project: ProjectView;
  tools: ToolsView;
  cases: CaseView[];
  /** Why the cases cannot be shown, when they cannot. */
  planProblem: string;
  check: CheckView | null;
  /** Why a check is due ("" when the code as it is has been checked, or nothing is new). */
  needsCheck: string;
  fix: FixView | null;
  gate: GateView;
  records: { count: number; file: string; unreadable: number };
  backup: { folder: string; lastAt: string | null; lastFile: string; problem: string };
  /** What the console is doing right now ("" when idle). */
  busy: string;
  /** A message for the user about the last thing they asked for. */
  notice: { tone: "ok" | "warn" | "bad"; text: string } | null;
}

export type Decision = "approve" | "decline" | "ignore" | "unignore";

export interface DecideRequest { caseId: string; decision: Decision; note: string }
export interface AnswerRequest { option: string; text: string; areas: string[] }
export interface SearchRequest { text: string; types: string[]; caseId: string; limit: number }
export interface ExportRequest { format: "json" | "csv"; text: string; types: string[]; caseId: string }
export interface PushRequest { head: string; confirmDeclined: boolean }

export type Result<T = unknown> = ({ ok: true } & T) | { ok: false; message: string };

/** What the preload script exposes to the window as `window.qac`. */
export interface ConsoleApi {
  getSnapshot(): Promise<ConsoleSnapshot>;
  onSnapshot(listener: (snapshot: ConsoleSnapshot) => void): () => void;
  refresh(): Promise<Result>;
  chooseFolder(kind: "project" | "backup"): Promise<Result>;
  saveSettings(settings: Partial<Settings>): Promise<Result>;
  backupNow(): Promise<Result>;
  searchRecords(request: SearchRequest): Promise<RecordView[]>;
  exportRecords(request: ExportRequest): Promise<Result<{ file: string }>>;
  runCheck(): Promise<Result>;
  answerCheck(answer: AnswerRequest): Promise<Result>;
  stopCheck(): Promise<Result>;
  setUpTestSprite(): Promise<Result>;
  decide(request: DecideRequest): Promise<Result>;
  answerFix(answer: AnswerRequest): Promise<Result>;
  previewPush(): Promise<PushPreview>;
  confirmPush(request: PushRequest): Promise<Result>;
}
