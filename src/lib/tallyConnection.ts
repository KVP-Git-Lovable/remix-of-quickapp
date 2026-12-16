// What QuickApp shows about the Tally connection. Pure functions, no React and no Supabase.
// The reason codes are those of tally_connection_incidents (20261215200000_tally_connection_monitoring.sql).
// The text of an alert itself is written by the database (tally_interruption_text).

const REASONS: Record<string, { label: string; help: string }> = {
  tally_unreachable: { label: 'TallyPrime is closed', help: 'Open TallyPrime on the connector PC to resume.' },
  tally_not_answering: { label: 'TallyPrime is not responding', help: 'Close any message TallyPrime is showing on the connector PC to resume.' },
  tally_error: { label: 'TallyPrime returned an error', help: 'Restart TallyPrime on the connector PC to resume.' },
  no_company: { label: 'No company is open in TallyPrime', help: 'Open your company on the connector PC to resume.' },
  several_companies: { label: 'More than one company is open in TallyPrime', help: 'Keep only your company open on the connector PC to resume.' },
  wrong_company: { label: 'A different company is open in TallyPrime', help: 'Open your company on the connector PC to resume.' },
  stopped: { label: 'The agent was stopped', help: 'Start the agent in the connector to resume.' },
  connector_closed: { label: 'The connector was closed', help: 'Open the connector on its PC to resume.' },
  connector_disconnected: { label: 'The connector was disconnected', help: 'Pair the connector again to resume.' },
  awaiting_pairing: { label: 'Waiting for pairing', help: 'Enter the new pairing code in the connector to resume.' },
  connector_silent: { label: 'The connector is not responding', help: 'The connector PC may be off, asleep or offline.' },
  quickapp_unreachable: { label: 'The connector PC could not reach QuickApp', help: 'Check the internet connection of the connector PC.' },
  quickapp_error: { label: 'QuickApp was not answering properly', help: 'Sync resumes by itself.' },
};

const PAUSED = ['no_company', 'several_companies', 'wrong_company', 'stopped'];

export interface TallyIncident {
  id: string;
  agent_name: string | null;
  reason: string;
  causes: { reason: string; at: string }[] | null;
  started_at: string;
  ended_at: string | null;
}

export interface TallyNotification {
  id: string;
  title: string;
  message: string;
  is_read: boolean | null;
  created_at: string;
  metadata: { state?: string; reason?: string } | null;
}

export type TallyTone = 'bad' | 'warn' | 'ok';

export const reasonLabel = (reason: string) => REASONS[reason]?.label ?? 'The connection was interrupted';
export const reasonHelp = (reason: string) => REASONS[reason]?.help ?? 'Check the connector PC.';

export function tallyTone(state?: string, reason?: string): TallyTone {
  if (state === 'restored') return 'ok';
  return reason && PAUSED.includes(reason) ? 'warn' : 'bad';
}

/** Every cause of an interruption once, in order, the final one included. */
export function incidentReasons(incident: Pick<TallyIncident, 'reason' | 'causes'>): string[] {
  const known = (Array.isArray(incident.causes) ? incident.causes : []).map((cause) => cause.reason);
  // "Not responding" is all QuickApp knew until the connector could say why.
  const learned = incident.reason !== 'connector_silent' && !known.includes(incident.reason);
  const all = [...(learned ? known.filter((reason) => reason !== 'connector_silent') : known), incident.reason];
  return all.filter((reason, index) => all.indexOf(reason) === index);
}

const count = (value: number, unit: string) => `${value} ${unit}${value === 1 ? '' : 's'}`;

/** Same wording as tally_duration_text in the database. */
export function durationText(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 1) return 'less than a minute';
  if (minutes < 60) return count(minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${count(hours, 'hour')} ${count(minutes % 60, 'minute')}` : count(hours, 'hour');
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${count(days, 'day')} ${count(hours % 24, 'hour')}` : count(days, 'day');
}

/** "Restored" is news for a while; an interruption is, until it is over. */
const RESTORED_IS_NEWS_MS = 12 * 60 * 60 * 1000;

/**
 * Which alert pops up, given the newest one of this person. Only the newest
 * counts: an interruption that is over must not pop up again.
 */
export function alertToShow(newest: TallyNotification | null, dismissedId: string | null, now: number): TallyNotification | null {
  if (!newest || newest.is_read || newest.id === dismissedId) return null;
  if (newest.metadata?.state === 'restored' && now - new Date(newest.created_at).getTime() > RESTORED_IS_NEWS_MS) return null;
  return newest;
}
