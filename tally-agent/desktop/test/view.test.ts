// The words the window and tray show for each state, and the validation the
// window and the main process share.
import test from "node:test";
import assert from "node:assert/strict";
import type { ActivityEntry } from "../../src/activity.ts";
import type { DesktopSnapshot } from "../src/shared/ipc.ts";
import {
  normalizePairingCode, validateAfterSeq, validatePairRequest, validateSettingsRequest, validateSupabaseUrl, validateTallyPort,
} from "../src/shared/validate.ts";
import {
  activityStatus, agentStatus, canStart, canStop, cloudStatus, companyName, formatDateTime, homeScreen, initialScreen,
  recordsText, recordTypeLabel, tallyStatus, timeAgo, trayTooltip,
} from "../src/shared/view.ts";

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object | null ? DeepPartial<NonNullable<T[K]>> | null : T[K] };

function snapshot(service: DeepPartial<DesktopSnapshot["service"]> = {}, top: Partial<DesktopSnapshot> = {}): DesktopSnapshot {
  const base: DesktopSnapshot = {
    app: { name: "QuickApp Tally Connector", version: "0.6.2", agentVersion: "0.6.2", packaged: true, dataDir: "C:\\data", addressBuiltIn: false },
    secureStorage: true,
    welcomeDismissed: false,
    startWithWindowsAvailable: true,
    preferences: { autoStartAgent: true, startWithWindows: false, minimizeToTray: true },
    alert: null,
    service: {
      configured: true, configError: null,
      settings: { supabaseUrl: "https://example.supabase.co", tallyPort: 9000, agentName: "Accounts PC" },
      paired: true, running: true, stopping: false, startedAt: "2026-12-10T10:00:00.000Z",
      agent: {
        paired: true, agentId: "a", tenantId: "t", backend: "online", tally: "connected",
        company: { guid: "g", name: "Acme Traders" }, boundCompany: { guid: "g", name: "Acme Traders" },
        lastError: null, lastHeartbeatAt: "2026-12-10T10:00:00.000Z", lastJob: null, tallyProblem: null, backendProblem: null,
      },
      pendingJobs: 0, currentJob: null, retry: null, tallyCheck: null,
      activity: { synced: 0, failed: 0, abandoned: 0, lastSyncedAt: null, lastFinishedAt: null },
    },
  };
  const merged = { ...base, ...top, service: { ...base.service, ...service } } as DesktopSnapshot;
  if (service.agent) merged.service.agent = { ...base.service.agent!, ...service.agent } as DesktopSnapshot["service"]["agent"];
  return merged;
}

test("QuickApp Cloud is shown as connected only while a running agent is actually online", () => {
  assert.deepEqual([cloudStatus(snapshot()).tone, cloudStatus(snapshot()).label], ["ok", "Connected"]);
  assert.equal(cloudStatus(snapshot({ running: false })).label, "Not connected");
  assert.equal(cloudStatus(snapshot({ running: false })).tone, "idle");
  assert.equal(cloudStatus(snapshot({ agent: { backend: "unknown" } })).label, "Connecting…");
  const offline = cloudStatus(snapshot({
    agent: { backend: "offline", lastError: "QuickApp could not be reached" },
    retry: { code: "network_unreachable", message: "QuickApp could not be reached", nextAttemptAt: "2026-12-10T10:00:05.000Z" },
  }));
  assert.equal(offline.label, "Disconnected");
  assert.equal(offline.tone, "bad");
  assert.match(offline.detail ?? "", /QuickApp could not be reached\. Trying again at/);
  assert.equal(cloudStatus(snapshot({ paired: false, running: false, agent: { paired: false, backend: "unpaired" } })).label, "Not paired");
  assert.equal(cloudStatus(snapshot({ paired: false, running: false, agent: { paired: false, backend: "revoked" } })).label, "Credential revoked");
  const unconfigured = cloudStatus(snapshot({ configured: false, configError: "The QuickApp Cloud address is not set", paired: false, running: false, agent: null }));
  assert.deepEqual(unconfigured, { tone: "idle", label: "Not configured", detail: "The QuickApp Cloud address is not set" });
});

test("TallyPrime status comes from the running agent, else from the last test, else is unknown", () => {
  assert.equal(tallyStatus(snapshot()).label, "Connected");
  assert.equal(tallyStatus(snapshot()).company, "Acme Traders");
  assert.equal(tallyStatus(snapshot({ agent: { tally: "disconnected", company: null, lastError: "TallyPrime could not be reached" } })).label, "Not reachable");
  assert.equal(tallyStatus(snapshot({ agent: { tally: "no_company", company: null, lastError: "No company is open in TallyPrime" } })).detail, "No company is open in TallyPrime");
  const mismatch = tallyStatus(snapshot({ agent: { tally: "company_mismatch" } }));
  assert.deepEqual([mismatch.tone, mismatch.label], ["bad", "Different company open"]);
  // When QuickApp is unreachable, lastError is about QuickApp: it must not be shown as Tally's reason.
  const mixed = tallyStatus(snapshot({ agent: { tally: "disconnected", backend: "offline", company: null, lastError: "QuickApp could not be reached" } }));
  assert.doesNotMatch(mixed.detail ?? "", /QuickApp could not be reached/);

  const stopped = { running: false, agent: { tally: "connected" as const } };
  assert.equal(tallyStatus(snapshot(stopped)).label, "Not checked", "a stopped agent's last status is not presented as current");
  const tested = tallyStatus(snapshot({ ...stopped, tallyCheck: { at: "2026-12-10T10:05:00.000Z", status: "disconnected", companyName: null, companyGuid: null, message: "TallyPrime could not be reached" } }));
  assert.deepEqual([tested.label, tested.detail], ["Not reachable", "TallyPrime could not be reached"]);
  assert.equal(companyName(snapshot({ running: false })), "Acme Traders (not open)");
  assert.equal(companyName(snapshot({ running: false, agent: { boundCompany: null } })), "—");
});

test("agent status and the buttons it allows", () => {
  assert.equal(agentStatus(snapshot()).label, "Running");
  assert.equal(agentStatus(snapshot({ currentJob: { id: "j", recordType: "PULL_MASTERS", attempt: 2, maxAttempts: 3, startedAt: "x" } })).detail, "Pull masters · attempt 2 of 3");
  assert.equal(agentStatus(snapshot({ retry: { code: "c", message: "m", nextAttemptAt: "2026-12-10T10:00:05.000Z" } })).label, "Reconnecting");
  assert.equal(agentStatus(snapshot({ stopping: true })).label, "Stopping…");
  assert.equal(agentStatus(snapshot({ running: false })).label, "Stopped");
  assert.equal(agentStatus(snapshot({ running: false, paired: false })).label, "Not paired");
  assert.equal(agentStatus(snapshot({ running: false, paired: false, configured: false })).label, "Not configured");

  assert.deepEqual([canStart(snapshot()), canStop(snapshot())], [false, true]);
  assert.deepEqual([canStart(snapshot({ running: false })), canStop(snapshot({ running: false }))], [true, false]);
  assert.equal(canStart(snapshot({ running: false, paired: false })), false);
  assert.equal(canStop(snapshot({ stopping: true })), false);
  assert.equal(trayTooltip(snapshot({ running: false })), "QuickApp Tally Connector — Stopped");
});

test("the first screen depends on pairing and on whether the welcome was seen", () => {
  const unpaired = { paired: false, running: false };
  assert.equal(initialScreen(snapshot(unpaired)), "welcome");
  assert.equal(initialScreen(snapshot(unpaired, { welcomeDismissed: true })), "pairing");
  assert.equal(initialScreen(snapshot()), "dashboard");
  assert.equal(homeScreen(snapshot(unpaired)), "pairing");
  assert.equal(homeScreen(snapshot()), "dashboard");
});

test("activity rows and times are worded from the recorded outcome", () => {
  const entry: ActivityEntry = {
    jobId: "j", recordType: "PULL_MASTERS", status: "synced", willRetry: false, recordsSent: 7, recordsAccepted: 7,
    recordsRejected: 0, attempt: 1, maxAttempts: 3, finishedAt: "2026-12-10T10:00:00.000Z", error: null,
  };
  assert.deepEqual(activityStatus(entry), { tone: "ok", label: "Successful" });
  assert.deepEqual(activityStatus({ ...entry, status: "failed", willRetry: true }), { tone: "warn", label: "Failed · will retry" });
  assert.deepEqual(activityStatus({ ...entry, status: "failed" }), { tone: "bad", label: "Failed" });
  assert.deepEqual(activityStatus({ ...entry, status: "abandoned" }), { tone: "idle", label: "Released" });
  assert.equal(recordsText(entry), "7");
  assert.equal(recordsText({ ...entry, recordsAccepted: 5, recordsRejected: 2 }), "5 (2 rejected)");
  assert.equal(recordsText({ ...entry, recordsAccepted: null }), "—");
  assert.equal(recordTypeLabel("PULL_MASTERS"), "Pull masters");
  assert.equal(recordTypeLabel("SOMETHING_NEW"), "SOMETHING_NEW");

  const now = new Date("2026-12-10T10:00:00.000Z").getTime();
  assert.equal(timeAgo(null, now), "Never");
  assert.equal(timeAgo("2026-12-10T09:59:57.000Z", now), "Just now");
  assert.equal(timeAgo("2026-12-10T09:59:20.000Z", now), "40 seconds ago");
  assert.equal(timeAgo("2026-12-10T09:57:00.000Z", now), "3 minutes ago");
  assert.equal(timeAgo("2026-12-10T08:00:00.000Z", now), "2 hours ago");
  assert.equal(timeAgo("2026-12-08T10:00:00.000Z", now), "2 days ago");
  assert.equal(timeAgo("not a date", now), "Never");
  assert.equal(formatDateTime(null), "—");
  assert.match(formatDateTime("2026-12-10T10:00:00.000Z"), /^2026-12-10 \d\d:\d\d:00$/);
});

test("validation: pairing requests", () => {
  // However it is typed, the code is sent in the form QuickApp issued it.
  for (const typed of [" tally-ab12cd34ef56 \n", "TALLY AB12CD34EF56", "ab12cd34ef56", "tally-ab12-cd34-ef56", "TALLYAB12CD34EF56", "AB12 CD34 EF56"]) {
    assert.equal(normalizePairingCode(typed), "TALLY-AB12CD34EF56", typed);
  }
  const ok = validatePairRequest({ pairingCode: "tally ab12cd34ef56", agentName: "  Accounts PC ", supabaseUrl: "https://example.supabase.co/" });
  assert.deepEqual(ok, { ok: true, value: { pairingCode: "TALLY-AB12CD34EF56", agentName: "Accounts PC", supabaseUrl: "https://example.supabase.co" } });
  assert.equal(validatePairRequest({ pairingCode: "TALLY-AB12CD34EF5", agentName: "x", supabaseUrl: "https://example.supabase.co" }).ok, false);
  assert.equal(validatePairRequest({ pairingCode: "TALLY-AB12CD34EF5G", agentName: "x", supabaseUrl: "https://example.supabase.co" }).ok, false);
  for (const bad of ["TALLY-AB12C-D34EF-56789-0ABCE", "TALLY-AB12CD34EF567", "QUICK-AB12CD34EF56", "TALLY-"]) {
    assert.equal(validatePairRequest({ pairingCode: bad, agentName: "x", supabaseUrl: "https://example.supabase.co" }).ok, false, bad);
  }
  assert.equal(validatePairRequest({ pairingCode: "x".repeat(65), agentName: "x", supabaseUrl: "https://example.supabase.co" }).ok, false);
  // An installed application sends no address: it pairs against the one it already has.
  for (const request of [{ pairingCode: "TALLY-AB12CD34EF56", agentName: "x" }, { pairingCode: "TALLY-AB12CD34EF56", agentName: "x", supabaseUrl: "" }]) {
    assert.deepEqual(validatePairRequest(request), { ok: true, value: { pairingCode: "TALLY-AB12CD34EF56", agentName: "x", supabaseUrl: "" } });
  }
});

test("validation: addresses, ports and settings", () => {
  assert.deepEqual(validateSupabaseUrl("https://example.supabase.co///"), { ok: true, value: "https://example.supabase.co" });
  assert.deepEqual(validateSupabaseUrl("http://127.0.0.1:54999"), { ok: true, value: "http://127.0.0.1:54999" });
  assert.deepEqual(validateSupabaseUrl("http://localhost:54321"), { ok: true, value: "http://localhost:54321" });
  for (const bad of ["", "example.supabase.co", "http://example.supabase.co", "ftp://example.com", "https://a:b@example.com", "https://example.com/?x=1", "https://example.com/#x", "x".repeat(301), 42, null]) {
    assert.equal(validateSupabaseUrl(bad).ok, false, String(bad));
  }
  assert.deepEqual(validateSupabaseUrl("  ", true), { ok: true, value: "" });

  assert.deepEqual(validateTallyPort("9000"), { ok: true, value: 9000 });
  assert.deepEqual(validateTallyPort(9100), { ok: true, value: 9100 });
  for (const bad of ["", "0", "65536", "9000.5", "90 00", "-1", "abc", 0, 70000, 1.5, null, undefined]) {
    assert.equal(validateTallyPort(bad).ok, false, String(bad));
  }

  assert.deepEqual(validateSettingsRequest({}), { ok: true, value: {} });
  assert.deepEqual(validateSettingsRequest({ tallyPort: "9100", agentName: " Head Office ", autoStartAgent: false, supabaseUrl: "" }),
    { ok: true, value: { tallyPort: 9100, agentName: "Head Office", autoStartAgent: false, supabaseUrl: "" } });
  assert.equal(validateSettingsRequest({ apiKey: "x" }).ok, false, "unknown fields are refused, not ignored");
  assert.equal(validateSettingsRequest({ minimizeToTray: 1 }).ok, false);
  assert.equal(validateSettingsRequest([]).ok, false);

  assert.equal(validateAfterSeq(12), 12);
  for (const junk of [-1, 1.5, "3", null, undefined, {}, Number.POSITIVE_INFINITY]) assert.equal(validateAfterSeq(junk), 0);
});
