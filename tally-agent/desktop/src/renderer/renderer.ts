// The window. It shows what the main process reports and passes on what the
// user asks for, through window.qtc (see preload). It has no Node.js access and
// no network access, never receives a credential, and writes text with
// textContent only, so nothing from outside is ever interpreted as markup.
import type { ActivityEntry } from "../../../src/activity.ts";
import type { LogEntry } from "../../../src/logSinks.ts";
import type { DesktopApi, DesktopSnapshot, Result, SaveSettingsRequest } from "../shared/ipc.ts";
import { validateAgentName, validatePairRequest, validateSupabaseUrl, validateTallyPort } from "../shared/validate.ts";
import {
  activityStatus, agentStatus, canStart, canStop, cloudStatus, companyName, formatDateTime, homeScreen, initialScreen,
  recordsText, recordTypeLabel, tallyStatus, timeAgo, type Screen, type StatusLine, type Tone,
} from "../shared/view.ts";

declare global {
  interface Window { qtc: DesktopApi }
}

const api = window.qtc;
const MAX_LOG_LINES = 1000;

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing element #${id}`);
  return element as T;
}

let snapshot: DesktopSnapshot;
let screen: Screen | null = null;
let lastLogSeq = 0;
let lastActivityKey = "";
let pairing = false;

// ---- small helpers ----------------------------------------------------------
function setText(target: string | HTMLElement, text: string) {
  const element = typeof target === "string" ? $(target) : target;
  if (element.textContent !== text) element.textContent = text;
}

function setMessage(id: string, tone: Tone | null, text = "") {
  const element = $(id);
  element.hidden = tone === null;
  if (tone) element.dataset.tone = tone;
  setText(element, text);
}

function setPill(pill: HTMLElement, tone: Tone, label: string) {
  pill.dataset.tone = tone;
  setText(pill.querySelector<HTMLElement>(".pill-label")!, label);
}

function setStatusCard(id: string, status: StatusLine) {
  const card = $(id);
  setPill(card.querySelector<HTMLElement>(".pill")!, status.tone, status.label);
  setText(card.querySelector<HTMLElement>(".detail")!, status.detail ?? "");
}

function bind(name: string, text: string) {
  for (const element of document.querySelectorAll<HTMLElement>(`[data-bind="${name}"]`)) setText(element, text);
}

/** Runs an action with its button disabled, so it cannot be sent twice. */
async function busy<T>(button: HTMLButtonElement, action: () => Promise<T>): Promise<T> {
  button.disabled = true;
  button.dataset.busy = "true";
  try {
    return await action();
  } finally {
    delete button.dataset.busy;
    render();
  }
}

function failureText(result: Result): string {
  return result.ok ? "" : result.message;
}

// ---- navigation -------------------------------------------------------------
function show(next: Screen) {
  if (next === "dashboard" && !snapshot.service.paired) next = "pairing";
  if (next === "pairing" && snapshot.service.paired) next = "dashboard";
  const changed = next !== screen;
  screen = next;
  document.body.dataset.screen = next;
  for (const section of document.querySelectorAll<HTMLElement>(".screen")) section.hidden = section.id !== `screen-${next}`;
  if (changed) {
    $("main").scrollTop = 0;
    if (next === "pairing") enterPairing();
    if (next === "settings") enterSettings();
    if (next === "activity") void loadActivity(true);
    if (next === "logs") scrollLogs(true);
  }
  render();
}

// ---- rendering ----------------------------------------------------------------
function renderChrome() {
  const home = homeScreen(snapshot);
  $("sidebar").hidden = screen === "welcome";
  setText("nav-home", home === "dashboard" ? "Dashboard" : "Pair Connector");
  for (const item of document.querySelectorAll<HTMLElement>(".nav-item")) {
    const target = item.dataset.nav === "home" ? home : item.dataset.nav;
    if (target === screen) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  }
  const agent = agentStatus(snapshot);
  setPill($("side-agent"), agent.tone, `Agent: ${agent.label}`);
  bind("app-version", snapshot.app.version);
  bind("agent-version", snapshot.app.agentVersion);
}

function renderAlert() {
  const { alert } = snapshot;
  const element = $("alert");
  // The welcome and pairing screens say themselves why this computer has to be paired.
  const show = alert !== null && screen !== "welcome" && screen !== "pairing";
  if (show) {
    element.dataset.tone = alert.tone;
    setText("alert-title", alert.title);
    setText("alert-message", alert.message);
    setText("alert-since", alert.state === "interrupted" ? `Since ${formatDateTime(alert.since)}` : "");
  }
  element.hidden = !show;
}

function renderDashboard() {
  const { service } = snapshot;
  const tally = tallyStatus(snapshot);
  setStatusCard("card-cloud", cloudStatus(snapshot));
  setStatusCard("card-tally", tally);
  setStatusCard("card-agent", agentStatus(snapshot));

  setText("dash-sub", service.settings.agentName);
  setText("fact-company", companyName(snapshot));
  setText("fact-agent-version", snapshot.app.agentVersion);
  // The agent does not ask TallyPrime for its version yet; say so rather than guess.
  setText("fact-tally-version", service.agent?.tally === "connected" || tally.tone === "ok" ? "Not reported by TallyPrime" : "—");

  const pendingKnown = service.pendingJobs !== null;
  setText("stat-pending", pendingKnown ? String(service.pendingJobs) : "—");
  // QuickApp reports this number with each heartbeat; between heartbeats it can be out of date.
  // Some QuickApp clouds do not report the number at all: say so once a heartbeat has arrived without it.
  setText("stat-pending-note", pendingKnown ? "In QuickApp, at the last heartbeat"
    : service.agent?.lastHeartbeatAt && service.agent.backend === "online" ? "Not reported by this QuickApp" : "Known after the first heartbeat");
  setText("stat-synced", String(service.activity.synced));
  setText("stat-failed", String(service.activity.failed));
  const now = Date.now();
  setText("stat-last-sync", timeAgo(service.activity.lastSyncedAt, now));
  setText("stat-last-sync-at", service.activity.lastSyncedAt ? formatDateTime(service.activity.lastSyncedAt) : "No job has completed yet");
  const heartbeat = service.agent?.lastHeartbeatAt ?? null;
  setText("stat-heartbeat", timeAgo(heartbeat, now));
  setText("stat-heartbeat-at", heartbeat ? formatDateTime(heartbeat) : "No heartbeat has been sent yet");

  const start = $<HTMLButtonElement>("dash-start");
  const stop = $<HTMLButtonElement>("dash-stop");
  const test = $<HTMLButtonElement>("dash-test");
  if (!start.dataset.busy) start.disabled = !canStart(snapshot);
  if (!stop.dataset.busy) stop.disabled = !canStop(snapshot);
  if (!test.dataset.busy) test.disabled = false;
  start.hidden = service.running;
  stop.hidden = !service.running;
}

function renderPairing() {
  const { service } = snapshot;
  const reason = service.agent?.backend === "revoked"
    ? "QuickApp no longer accepts this connector's credential (it was revoked or replaced). Pair this computer again."
    : !snapshot.secureStorage
      ? "Windows cannot encrypt a credential on this computer right now, so pairing is not possible."
      // Only what explains why pairing is needed (an unreadable credential), not unrelated errors.
      : !service.paired && /pair the agent again/i.test(service.agent?.lastError ?? "") ? service.agent!.lastError : null;
  const banner = $("pair-reason");
  banner.hidden = reason === null;
  setText(banner, reason ?? "");
  $<HTMLButtonElement>("pair-submit").disabled = pairing || !snapshot.secureStorage;
  // An installed application knows its QuickApp address: only the pairing code is asked for.
  $("pair-url-field").hidden = snapshot.app.addressBuiltIn;
  $("pair-progress").hidden = !pairing;
}

function renderSettingsState() {
  const { service } = snapshot;
  const builtIn = snapshot.app.addressBuiltIn;
  const locked = service.paired || builtIn;
  $<HTMLInputElement>("set-url").disabled = locked;
  setText("set-url-hint", builtIn
    ? "Set by this application. You do not need to change it."
    : locked
    ? "Disconnect this computer (below) before changing the address: the stored credential belongs to this address."
    : service.configError && service.settings.supabaseUrl ? service.configError : "The address of your QuickApp backend. It starts with https://");
  const login = $<HTMLInputElement>("set-login");
  login.disabled = !snapshot.startWithWindowsAvailable;
  setText("set-login-hint", snapshot.startWithWindowsAvailable
    ? "Open this application, in the system tray, when you sign in to Windows."
    : "Available in the installed application (not when it is run from source).");
  setText("about-agent-id", service.agent?.agentId ?? "Not paired");
  setText("about-data-dir", snapshot.app.dataDir);
  $("disconnect-section").hidden = !service.paired && service.agent?.backend !== "revoked";
}

function render() {
  if (!snapshot || !screen) return;
  renderChrome();
  renderAlert();
  $("welcome-address-item").hidden = snapshot.app.addressBuiltIn;
  if (screen === "dashboard") renderDashboard();
  if (screen === "pairing") renderPairing();
  if (screen === "settings") renderSettingsState();
  if (screen === "activity") {
    const totals = snapshot.service.activity;
    const key = `${totals.synced}/${totals.failed}/${totals.abandoned}/${totals.lastFinishedAt}`;
    if (key !== lastActivityKey) void loadActivity(false);
  }
}

// ---- pairing --------------------------------------------------------------------
function enterPairing() {
  const url = $<HTMLInputElement>("pair-url");
  if (!url.value) url.value = snapshot.service.settings.supabaseUrl;
  setMessage("pair-message", null);
  ($<HTMLInputElement>(snapshot.app.addressBuiltIn || url.value ? "pair-code" : "pair-url")).focus();
}

async function submitPairing(event: Event) {
  event.preventDefault();
  if (pairing) return;
  const code = $<HTMLInputElement>("pair-code");
  let address = "";
  if (!snapshot.app.addressBuiltIn) {
    const url = validateSupabaseUrl($<HTMLInputElement>("pair-url").value);
    if (!url.ok) return setMessage("pair-message", "bad", url.message);
    address = url.value;
  }
  // The agent name is not asked here; it can be changed in Settings.
  const request = validatePairRequest({
    supabaseUrl: address,
    pairingCode: code.value,
    agentName: snapshot.service.settings.agentName,
  });
  if (!request.ok) return setMessage("pair-message", "bad", request.message);

  pairing = true;
  setMessage("pair-message", null);
  setText("pair-progress-text", "Contacting QuickApp…");
  render();
  let result: Result;
  try {
    result = await api.pair(request.value);
  } catch {
    result = { ok: false, code: "unexpected_error", message: "Pairing could not be completed" };
  }
  pairing = false;
  // The code works once: do not keep it in the window whatever happened.
  code.value = "";
  if (result.ok) {
    setMessage("pair-message", "ok", "Paired. The credential is stored encrypted on this computer.");
    snapshot = await api.getSnapshot();
    show("dashboard");
  } else {
    setMessage("pair-message", "bad", failureText(result));
    render();
    code.focus();
  }
}

// ---- dashboard actions ------------------------------------------------------------
async function runDashboardAction(button: HTMLButtonElement, action: () => Promise<Result>) {
  setMessage("dash-message", null);
  const result = await busy(button, action);
  if (!result.ok) setMessage("dash-message", "bad", failureText(result));
}

async function testTally(button: HTMLButtonElement) {
  setMessage("dash-message", "idle", "Asking TallyPrime which company is open…");
  const result = await busy(button, () => api.testTally());
  if (!result.ok) return setMessage("dash-message", "bad", failureText(result));
  const { check } = result;
  if (check.status === "connected") setMessage("dash-message", "ok", `TallyPrime answered. Open company: ${check.companyName}.`);
  else setMessage("dash-message", check.status === "no_company" ? "warn" : "bad", check.message ?? "TallyPrime did not answer as expected.");
}

// ---- activity -----------------------------------------------------------------------
function cell(row: HTMLTableRowElement, text: string, className = ""): HTMLTableCellElement {
  const td = row.insertCell();
  td.textContent = text;
  if (className) td.className = className;
  return td;
}

function renderActivity(entries: ActivityEntry[]) {
  const body = $<HTMLTableSectionElement>("activity-rows");
  body.replaceChildren();
  for (const entry of entries) {
    const row = body.insertRow();
    cell(row, formatDateTime(entry.finishedAt), "when");
    cell(row, recordTypeLabel(entry.recordType));
    const status = activityStatus(entry);
    const pill = document.createElement("span");
    pill.className = "pill";
    pill.dataset.tone = status.tone;
    pill.append(document.createElement("i"), Object.assign(document.createElement("span"), { textContent: status.label }));
    row.insertCell().append(pill);
    cell(row, recordsText(entry), "num");
    // The classic QuickApp cloud has no attempt limit: show the attempt alone.
    cell(row, entry.maxAttempts > entry.attempt ? `${entry.attempt} of ${entry.maxAttempts}` : String(entry.attempt), "num");
    cell(row, entry.jobId, "mono");
    cell(row, entry.error ?? "—", "error");
  }
  $("activity-table").hidden = entries.length === 0;
  $("activity-empty").hidden = entries.length > 0;
}

async function loadActivity(force: boolean) {
  const totals = snapshot.service.activity;
  const key = `${totals.synced}/${totals.failed}/${totals.abandoned}/${totals.lastFinishedAt}`;
  if (!force && key === lastActivityKey) return;
  lastActivityKey = key;
  renderActivity(await api.listActivity());
}

// ---- settings -------------------------------------------------------------------------
function enterSettings() {
  const { service, preferences } = snapshot;
  $<HTMLInputElement>("set-url").value = service.settings.supabaseUrl;
  $<HTMLInputElement>("set-port").value = String(service.settings.tallyPort);
  $<HTMLInputElement>("set-name").value = service.settings.agentName;
  $<HTMLInputElement>("set-autostart").checked = preferences.autoStartAgent;
  $<HTMLInputElement>("set-login").checked = preferences.startWithWindows;
  $<HTMLInputElement>("set-tray").checked = preferences.minimizeToTray;
  setMessage("settings-message", null);
}

async function saveSettings(event: Event) {
  event.preventDefault();
  const port = validateTallyPort($<HTMLInputElement>("set-port").value);
  if (!port.ok) return setMessage("settings-message", "bad", port.message);
  const name = validateAgentName($<HTMLInputElement>("set-name").value);
  if (!name.ok) return setMessage("settings-message", "bad", name.message);
  const request: SaveSettingsRequest = {
    tallyPort: port.value,
    agentName: name.value,
    autoStartAgent: $<HTMLInputElement>("set-autostart").checked,
    minimizeToTray: $<HTMLInputElement>("set-tray").checked,
  };
  if (!snapshot.service.paired && !snapshot.app.addressBuiltIn) {
    const url = validateSupabaseUrl($<HTMLInputElement>("set-url").value, true);
    if (!url.ok) return setMessage("settings-message", "bad", url.message);
    request.supabaseUrl = url.value;
  }
  if (snapshot.startWithWindowsAvailable) request.startWithWindows = $<HTMLInputElement>("set-login").checked;

  setMessage("settings-message", null);
  $("settings-progress").hidden = false;
  const result = await busy($<HTMLButtonElement>("settings-save"), () => api.saveSettings(request));
  $("settings-progress").hidden = true;
  $<HTMLButtonElement>("settings-save").disabled = false;
  if (result.ok) {
    snapshot = await api.getSnapshot();
    enterSettings();
    setMessage("settings-message", "ok", "Settings saved.");
    render();
  } else {
    setMessage("settings-message", "bad", failureText(result));
  }
}

function askDisconnect() {
  const dialog = $<HTMLDialogElement>("disconnect-dialog");
  dialog.returnValue = "cancel";
  dialog.showModal();
}

async function disconnectConfirmed() {
  const dialog = $<HTMLDialogElement>("disconnect-dialog");
  if (dialog.returnValue !== "confirm") return;
  const result = await busy($<HTMLButtonElement>("settings-disconnect"), () => api.unpair());
  $<HTMLButtonElement>("settings-disconnect").disabled = false;
  if (!result.ok) return setMessage("settings-message", "bad", failureText(result));
  snapshot = await api.getSnapshot();
  $<HTMLInputElement>("pair-code").value = "";
  show("pairing");
}

// ---- logs ---------------------------------------------------------------------------------
function scrollLogs(force: boolean) {
  const box = $("log-lines");
  if (force || $<HTMLInputElement>("logs-follow").checked) box.scrollTop = box.scrollHeight;
}

function appendLogs(entries: LogEntry[]) {
  const box = $("log-lines");
  for (const entry of entries) {
    if (entry.seq <= lastLogSeq) continue;
    lastLogSeq = entry.seq;
    const line = document.createElement("div");
    line.className = "log-line";
    line.dataset.level = entry.level;
    line.textContent = entry.line;
    box.append(line);
  }
  while (box.childElementCount > MAX_LOG_LINES) box.firstElementChild!.remove();
  $("logs-empty").hidden = box.childElementCount > 0;
  box.hidden = box.childElementCount === 0;
  if (screen === "logs") scrollLogs(false);
}

// ---- start ---------------------------------------------------------------------------------
function wire() {
  $("welcome-start").addEventListener("click", () => {
    void api.dismissWelcome();
    show("pairing");
  });
  for (const item of document.querySelectorAll<HTMLElement>(".nav-item")) {
    item.addEventListener("click", () => show(item.dataset.nav === "home" ? homeScreen(snapshot) : item.dataset.nav as Screen));
  }
  $("pair-form").addEventListener("submit", (event) => { void submitPairing(event); });

  const start = $<HTMLButtonElement>("dash-start");
  const stop = $<HTMLButtonElement>("dash-stop");
  const test = $<HTMLButtonElement>("dash-test");
  start.addEventListener("click", () => { void runDashboardAction(start, () => api.startAgent()); });
  stop.addEventListener("click", () => { void runDashboardAction(stop, () => api.stopAgent()); });
  test.addEventListener("click", () => { void testTally(test); });
  $("dash-open-activity").addEventListener("click", () => show("activity"));
  $("dash-open-settings").addEventListener("click", () => show("settings"));

  $("activity-refresh").addEventListener("click", () => { void loadActivity(true); });
  $("settings-form").addEventListener("submit", (event) => { void saveSettings(event); });
  $("settings-disconnect").addEventListener("click", askDisconnect);
  $("disconnect-dialog").addEventListener("close", () => { void disconnectConfirmed(); });
  $<HTMLSelectElement>("logs-filter").addEventListener("change", (event) => {
    $("log-lines").dataset.filter = (event.target as HTMLSelectElement).value;
    scrollLogs(false);
  });
}

async function main() {
  wire();
  snapshot = await api.getSnapshot();
  api.onSnapshot((next) => {
    const wasPaired = snapshot.service.paired;
    snapshot = next;
    // Follow the pairing state: a revoked connector goes back to pairing, a paired one to its dashboard.
    if (wasPaired && !next.service.paired && screen === "dashboard") return show("pairing");
    if (!wasPaired && next.service.paired && (screen === "pairing" || screen === "welcome") && !pairing) return show("dashboard");
    render();
  });
  api.onLog((entry) => appendLogs([entry]));
  appendLogs(await api.listLogs(0));
  show(initialScreen(snapshot));
  // Keep "3 minutes ago" honest while nothing else changes.
  setInterval(render, 15_000);
}

main().catch((error) => {
  document.body.dataset.screen = "error";
  const note = document.createElement("p");
  note.className = "empty";
  note.textContent = `The window could not start: ${error instanceof Error ? error.message : String(error)}`;
  $("main").replaceChildren(note);
});
