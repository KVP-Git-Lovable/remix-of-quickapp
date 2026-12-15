// Turns a snapshot into the words and colours the window and the tray show.
//
// Every label here is derived from the snapshot, which the main process builds
// from the agent's own state and QuickApp's responses. Nothing is assumed:
// when a status is not known, it says so.
// Pure functions: no Node.js or browser APIs (so they are tested directly).
import type { ActivityEntry } from "../../../src/activity.ts";
import type { DesktopSnapshot } from "./ipc.ts";

export type Tone = "ok" | "warn" | "bad" | "idle";
export interface StatusLine { tone: Tone; label: string; detail: string | null }
export type Screen = "welcome" | "pairing" | "dashboard" | "activity" | "settings" | "logs";

const RECORD_TYPES: Record<string, string> = {
  PULL_MASTERS: "Pull masters", PULL_OUTSTANDING: "Pull outstanding balances", RUN_SYNC: "Sync from Tally",
  LEDGER: "Ledger to Tally", STOCK_ITEM: "Stock item to Tally", SALES_VOUCHER: "Sales invoice to Tally", RECEIPT_VOUCHER: "Receipt to Tally",
};

export function recordTypeLabel(recordType: string): string {
  return RECORD_TYPES[recordType] ?? recordType;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function formatTime(iso: string | null | undefined): string {
  const full = formatDateTime(iso);
  return full === "—" ? full : full.slice(11);
}

/** "just now", "3 minutes ago" … relative to `nowMs`. */
export function timeAgo(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return "Never";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "Never";
  const seconds = Math.max(0, Math.round((nowMs - then) / 1000));
  if (seconds < 10) return "Just now";
  if (seconds < 60) return `${seconds} seconds ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return minutes === 1 ? "1 minute ago" : `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

/** QuickApp Cloud, as far as this computer knows. */
export function cloudStatus(snapshot: DesktopSnapshot): StatusLine {
  const { service } = snapshot;
  if (!service.configured) {
    return { tone: "idle", label: "Not configured", detail: service.configError ?? "The QuickApp Cloud address is not set" };
  }
  if (service.agent?.backend === "revoked") {
    return { tone: "bad", label: "Credential revoked", detail: "QuickApp no longer accepts this connector. Pair it again." };
  }
  if (!service.paired) {
    return { tone: "idle", label: "Not paired", detail: service.agent?.lastError ?? "Enter a pairing code to connect this computer" };
  }
  if (!service.running) {
    const last = service.agent?.lastHeartbeatAt;
    return { tone: "idle", label: "Not connected", detail: last ? `The agent is stopped. Last heartbeat ${formatDateTime(last)}` : "The agent is stopped" };
  }
  if (service.agent?.backend === "online") {
    return { tone: "ok", label: "Connected", detail: `Last heartbeat ${formatTime(service.agent.lastHeartbeatAt)}` };
  }
  if (service.agent?.backend === "offline") {
    const retry = service.retry ? ` Trying again at ${formatTime(service.retry.nextAttemptAt)}.` : "";
    return { tone: "bad", label: "Disconnected", detail: `${service.retry?.message ?? service.agent.lastError ?? "QuickApp could not be reached"}.${retry}` };
  }
  return { tone: "warn", label: "Connecting…", detail: "Waiting for the first answer from QuickApp" };
}

const TALLY_LABELS: Record<string, { tone: Tone; label: string; fallback: string }> = {
  connected: { tone: "ok", label: "Connected", fallback: "" },
  disconnected: { tone: "bad", label: "Not reachable", fallback: "TallyPrime is not answering. Check that it is open and that its HTTP server is enabled." },
  no_company: { tone: "warn", label: "No company selected", fallback: "Open one company in TallyPrime" },
  company_mismatch: { tone: "bad", label: "Different company open", fallback: "The company open in TallyPrime is not the one this connector is paired for" },
  error: { tone: "bad", label: "Error", fallback: "TallyPrime answered in an unexpected way" },
};

/** TallyPrime: from the running agent, otherwise from the last connection test. */
export function tallyStatus(snapshot: DesktopSnapshot): StatusLine & { company: string | null; checkedAt: string | null } {
  const { service } = snapshot;
  const agent = service.agent;
  if (service.running && agent && agent.tally !== "unknown") {
    const known = TALLY_LABELS[agent.tally];
    // lastError describes Tally only when the heartbeat itself succeeded.
    const reason = agent.backend === "online" ? agent.lastError : null;
    return {
      tone: known.tone, label: known.label, company: agent.company?.name ?? null, checkedAt: agent.lastHeartbeatAt,
      detail: agent.tally === "connected" ? `Port ${service.settings.tallyPort}` : reason ?? known.fallback,
    };
  }
  const check = service.tallyCheck;
  if (check) {
    const known = TALLY_LABELS[check.status];
    return {
      tone: known.tone, label: known.label, company: check.companyName, checkedAt: check.at,
      detail: check.status === "connected" ? `Port ${service.settings.tallyPort} · tested ${formatTime(check.at)}` : check.message ?? known.fallback,
    };
  }
  return { tone: "idle", label: "Not checked", detail: "Use Test Tally Connection", company: null, checkedAt: null };
}

export function agentStatus(snapshot: DesktopSnapshot): StatusLine {
  const { service } = snapshot;
  if (service.stopping) return { tone: "warn", label: "Stopping…", detail: "Finishing the current request" };
  if (service.running) {
    if (service.currentJob) {
      const job = service.currentJob;
      return { tone: "ok", label: "Synchronising", detail: `${recordTypeLabel(job.recordType)} · attempt ${job.attempt} of ${job.maxAttempts}` };
    }
    if (service.retry) return { tone: "warn", label: "Reconnecting", detail: `Trying again at ${formatTime(service.retry.nextAttemptAt)}` };
    return { tone: "ok", label: "Running", detail: service.startedAt ? `Started ${formatDateTime(service.startedAt)}` : null };
  }
  if (!service.configured) return { tone: "idle", label: "Not configured", detail: "Set the QuickApp Cloud address first" };
  if (!service.paired) return { tone: "idle", label: "Not paired", detail: "Pair this connector to start synchronising" };
  return { tone: "idle", label: "Stopped", detail: "Nothing is synchronised while the agent is stopped" };
}

export const canStart = (snapshot: DesktopSnapshot): boolean =>
  snapshot.service.configured && snapshot.service.paired && !snapshot.service.running;

export const canStop = (snapshot: DesktopSnapshot): boolean =>
  snapshot.service.running && !snapshot.service.stopping;

/** The company this connector is bound to in QuickApp, else the one currently open. */
export function companyName(snapshot: DesktopSnapshot): string {
  const agent = snapshot.service.agent;
  const open = tallyStatus(snapshot).company;
  if (open) return open;
  if (agent?.boundCompany?.name) return `${agent.boundCompany.name} (not open)`;
  return "—";
}

export function activityStatus(entry: ActivityEntry): { tone: Tone; label: string } {
  if (entry.status === "synced") return { tone: "ok", label: "Successful" };
  if (entry.status === "abandoned") return { tone: "idle", label: "Released" };
  return entry.willRetry ? { tone: "warn", label: "Failed · will retry" } : { tone: "bad", label: "Failed" };
}

export function recordsText(entry: ActivityEntry): string {
  if (entry.recordsAccepted === null) return "—";
  return entry.recordsRejected ? `${entry.recordsAccepted} (${entry.recordsRejected} rejected)` : String(entry.recordsAccepted);
}

/** Where the window opens. */
export function initialScreen(snapshot: DesktopSnapshot): Screen {
  if (snapshot.service.paired) return "dashboard";
  return snapshot.welcomeDismissed ? "pairing" : "welcome";
}

/** Screens that make sense for the current state: a paired connector has no pairing screen in its menu. */
export function homeScreen(snapshot: DesktopSnapshot): Screen {
  return snapshot.service.paired ? "dashboard" : "pairing";
}

export function trayTooltip(snapshot: DesktopSnapshot): string {
  const interrupted = snapshot.alert?.state === "interrupted" ? snapshot.alert.title : null;
  return `${snapshot.app.name} — ${interrupted ?? agentStatus(snapshot).label}`;
}
