// The contract between the main process and the window.
//
// Everything that crosses this boundary is listed here. Nothing in it is a
// credential: the test sign-ins, the local test database's keys and git's own
// sign-in never leave the programs that hold them, and none of them is part of
// a snapshot.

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
  stopDatabase: "qac:stop-database",
  decide: "qac:decide",
  answerFix: "qac:answer-fix",
  openEvidence: "qac:open-evidence",
  previewPush: "qac:preview-push",
  confirmPush: "qac:confirm-push",
  chooseFix: "qac:choose-fix",
} as const;

/** Notifications: main -> window. */
export const EVENTS = {
  snapshot: "qac:snapshot",
} as const;

/** "blocked" is a test that could not run to a result (it was skipped, or the run broke off). */
export type CaseStatus = "passed" | "failed" | "blocked" | "not_run";

/** The files behind one page a test covers: where a fix for it would most likely be made. */
export interface CodeView {
  page: string;
  /** The file the page is written in ("" when it could not be found). */
  file: string;
  /** Parts of the page that few other pages use; `pages` is how many pages use the part. */
  parts: { path: string; pages: number }[];
  more: number;
}

/** What Playwright kept of a failed run. The addresses are files the window may show, never a web address. */
export interface EvidenceView {
  screenshots: string[];
  video: string;
  /** True when a step trace was kept; it opens in Playwright's own viewer. */
  trace: boolean;
  /** What the test did, step by step, read from the trace. */
  steps: { text: string; failed: boolean }[];
}

export interface CaseView {
  id: string;
  title: string;
  /** The part of the app the test belongs to (the group it is written in). */
  area: string;
  /** The test's file, from the project folder, and its line. */
  file: string;
  line: number;
  /** Written by a person, or generated in this console from an approved plan. */
  origin: "existing" | "generated";
  /** What the test does, step by step, in plain words. */
  does: string[];
  /** What it expects. */
  expects: string[];
  /** The pages of the app it covers. */
  pages: string[];
  /** The files behind those pages, read from the app's code. */
  code: CodeView[];
  status: CaseStatus;
  lastRunAt: string | null;
  /** Why it failed or could not run. */
  reason: string;
  /** How long the last run took, in seconds (0 when not known). */
  seconds: number;
  /** True when the result is for exactly the code the project folder has now. */
  current: boolean;
  evidence: EvidenceView | null;
  decision: "ignored" | "declined" | null;
  decisionAt: string | null;
  decisionNote: string;
  /** Commits made for this test: fixes of the app, and repairs of the test itself. */
  fixes: { at: string; commit: string; summary: string; files: string[]; mode: "fix" | "repair" }[];
  /** How many fixes or repairs for this test were discarded. */
  discarded: number;
  /** For a generated test: the description of the feature it was written for. */
  generatedFor: string;
}

export interface Settings {
  projectFolder: string;
  mainBranch: string;
  devBranch: string;
  remote: string;
  backupFolder: string;
  /** Which Claude model does which job; "" leaves the choice to Claude Code. */
  modelPlan: string;
  modelTest: string;
  modelRepair: string;
  modelFix: string;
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
  /** Files of the app or its tests that differ from the last commit. */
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
  /** Docker runs the local test database. */
  docker: { found: boolean; running: boolean; version: string; problem: string };
  /** Playwright runs the tests. */
  playwright: { found: boolean; version: string; problem: string };
  /** The local test database, when this console started it. */
  database: { running: boolean; address: string };
  claude: { found: boolean; signedIn: boolean; version: string; problem: string };
}

export type StepKey = "free" | "stack" | "existing" | "feature" | "pages";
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

/** One thing that can be ticked in a question: a scenario of a test plan, or a new test. */
export interface QuestionItem {
  id: string;
  title: string;
  /** What it is, in plain words, one line each. */
  lines: string[];
  selected: boolean;
  /** True when it cannot be ticked (an unreliable test). */
  locked?: boolean;
  /** A short mark next to the title, e.g. "3 of 3 passed". */
  mark?: string;
  tone?: "ok" | "warn" | "bad";
}

export interface Question {
  /** What is being asked; the answer names one of the options. */
  kind: string;
  title: string;
  text: string;
  options: { id: string; label: string; primary?: boolean; danger?: boolean }[];
  /** When set, a text box is shown and its content is sent with the answer. */
  textLabel?: string;
  /** When set, a one-line box is shown and its content is sent with the answer. */
  shortLabel?: string;
  shortValue?: string;
  /** When set, the items can be ticked and the ticked ones are sent with the answer. */
  items?: QuestionItem[];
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
  /** The tests this check ran first, because they open a page the change touches (empty when it ran them in one go). */
  first: string[];
  summary: string;
}

export interface FixFile { path: string; kind: string; before: string; after: string }

export interface FixView {
  /** "fix": Claude Code changes the app. "repair": Playwright's healer changes the test. */
  mode: "fix" | "repair";
  caseId: string;
  title: string;
  round: number;
  maxRounds: number;
  state: "working" | "asking" | "review" | "failed";
  /** What is happening now, in a sentence. */
  stage: string;
  /** What the agent said it changed and why. */
  explanation: string;
  files: FixFile[];
  results: { caseId: string; title: string; status: CaseStatus; reason: string; runs: string }[];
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

/** An accepted fix or repaired test that is in what would be pushed, and whether the user left it out. */
export interface FixChoiceView {
  /** The commit of the fix. */
  commit: string;
  mode: "fix" | "repair";
  /** The test it was made for. */
  title: string;
  summary: string;
  files: string[];
  at: string;
  /** "in": it goes with the push. "out": a later commit undoes it, so the pushed code is without it. */
  state: "in" | "out";
  /** The commit that undoes it ("" while it is in). */
  undoneBy: string;
}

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
  /** The fixes and repaired tests in this push, and which of them were left out. */
  fixes: FixChoiceView[];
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

export interface CoveragePage { path: string; tests: number; notTestable: string }

export interface CoverageArea {
  name: string;
  pages: CoveragePage[];
  /** Pages at least one test opens. */
  covered: number;
  tests: number;
  /** An approved plan for this area is in the project. */
  planned: boolean;
}

export interface Coverage {
  pages: number;
  covered: number;
  notTestable: number;
  areas: CoverageArea[];
  problems: string[];
  projectFile: { found: boolean; path: string; testsAtATime: number };
}

export interface ReadyItem { name: string; ok: boolean; detail: string; needed: boolean }

export interface ConsoleSnapshot {
  app: { name: string; version: string; packaged: boolean; dataFolder: string };
  settings: Settings;
  project: ProjectView;
  tools: ToolsView;
  cases: CaseView[];
  /** Why the tests cannot be shown, when they cannot. */
  planProblem: string;
  /** The whole app: every page in its area, and which pages a test opens. */
  coverage: Coverage;
  /** What the project folder needs for a check, each with whether it is there. */
  ready: ReadyItem[];
  check: CheckView | null;
  /** Why a check is due ("" when the code as it is has been checked, or nothing is new). */
  needsCheck: string;
  fix: FixView | null;
  /** The accepted fixes and repaired tests the main branch does not have yet: the user chooses which of them go. */
  fixes: FixChoiceView[];
  gate: GateView;
  records: {
    count: number; file: string; unreadable: number;
    /** The starts of Claude in the last 7 days, added up from the record. */
    claudeWeek: { starts: number; read: number; written: number; apiPrice: number };
  };
  backup: { folder: string; lastAt: string | null; lastFile: string; problem: string };
  /** What the console is doing right now ("" when idle). */
  busy: string;
  /** A message for the user about the last thing they asked for. */
  notice: { tone: "ok" | "warn" | "bad"; text: string } | null;
}

/** "approve": fix the app. "repair": the test is wrong, repair the test. */
export type Decision = "approve" | "decline" | "ignore" | "unignore" | "repair";

export interface DecideRequest { caseId: string; decision: Decision; note: string }
export interface AnswerRequest { option: string; text: string; short: string; picked: string[] }
export interface EvidenceRequest { caseId: string; what: "trace" | "video" | "folder" }
export interface SearchRequest { text: string; types: string[]; caseId: string; limit: number }
export interface ExportRequest { format: "json" | "csv"; text: string; types: string[]; caseId: string }
export interface PushRequest { head: string; confirmDeclined: boolean }
/** "leave_out": undo the fix with a new commit. "put_back": undo that commit again. */
export interface FixChoiceRequest { commit: string; choice: "leave_out" | "put_back" }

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
  stopDatabase(): Promise<Result>;
  decide(request: DecideRequest): Promise<Result>;
  answerFix(answer: AnswerRequest): Promise<Result>;
  openEvidence(request: EvidenceRequest): Promise<Result>;
  previewPush(): Promise<PushPreview>;
  confirmPush(request: PushRequest): Promise<Result>;
  chooseFix(request: FixChoiceRequest): Promise<Result>;
}
