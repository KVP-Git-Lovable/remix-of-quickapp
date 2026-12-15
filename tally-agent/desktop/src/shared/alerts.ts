// The words of the connection alerts: what happened, and what to do about it.
// Pure functions: no Node.js or browser APIs.
import type { AlertReason, ConnectionAlert } from "./ipc.ts";

type AlertText = Pick<ConnectionAlert, "tone" | "title" | "message">;

export function interruptedText(reason: AlertReason, company: string | null): AlertText {
  const open = company ? `Open ${company}` : "Open your company";
  switch (reason) {
    case "tally_unreachable":
      return { tone: "bad", title: "Tally sync interrupted", message: "TallyPrime is closed or can't be reached on this PC. Open TallyPrime to resume." };
    case "tally_not_answering":
      return { tone: "bad", title: "Tally sync interrupted", message: "TallyPrime is open but not responding. Close any message it is showing to resume." };
    case "tally_error":
      return { tone: "bad", title: "Tally sync interrupted", message: "TallyPrime returned an error. Restart TallyPrime to resume." };
    case "no_company":
      return { tone: "warn", title: "Tally sync paused", message: `No company is open in TallyPrime. ${open} to resume.` };
    case "several_companies":
      return { tone: "warn", title: "Tally sync paused", message: `More than one company is open in TallyPrime. Keep only ${company ?? "your company"} open to resume.` };
    case "wrong_company":
      return { tone: "warn", title: "Tally sync paused", message: `A different company is open in TallyPrime. ${open} to resume.` };
    case "quickapp_unreachable":
      return { tone: "bad", title: "QuickApp connection lost", message: "This PC can't reach QuickApp. Check the internet connection. The connector keeps retrying." };
    case "quickapp_error":
      return { tone: "bad", title: "QuickApp connection lost", message: "QuickApp is not responding properly. The connector keeps retrying." };
    case "pairing_replaced":
      return { tone: "bad", title: "Connector disconnected", message: "QuickApp no longer accepts this PC, usually because another computer was paired. Pair this PC again to resume." };
    case "stopped":
      return { tone: "warn", title: "Tally sync stopped", message: "The connector was stopped on this PC. Start the agent to resume." };
  }
}

export function restoredText(durationMs: number): AlertText {
  return { tone: "ok", title: "Tally sync restored", message: `The connection is working again after ${durationText(durationMs)}.` };
}

const count = (value: number, unit: string) => `${value} ${unit}${value === 1 ? "" : "s"}`;

export function durationText(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "less than a minute";
  if (minutes < 60) return count(minutes, "minute");
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${count(hours, "hour")} ${count(minutes % 60, "minute")}` : count(hours, "hour");
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${count(days, "day")} ${count(hours % 24, "hour")}` : count(days, "day");
}
