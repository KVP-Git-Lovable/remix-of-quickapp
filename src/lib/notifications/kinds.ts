/**
 * Which feature sent a notification.
 *
 * `type` is the engine's own word -- report_delivery, RECORD_CREATED,
 * leaderboard_banner -- so it groups badly and reads worse. These are the
 * kinds a person thinks in, and they are defined once so the admin history
 * and the reader's own history cannot drift apart.
 */
export interface Kind {
  id: string;
  label: string;
  /** The raw `notifications.type` values that belong to this kind. */
  types: string[];
  /** Chip colours, light and dark. */
  tone: string;
}

export const KINDS: Kind[] = [
  /* Spotlight is the BANNER, nothing else. Lumping the point awards in here
     meant filtering to Spotlight showed "You earned 15 points" six times and
     the actual board once. */
  { id: 'spotlight', label: 'Spotlight', types: ['spotlight'],
    tone: 'bg-violet-100 text-violet-700 border-violet-200 dark:bg-violet-950 dark:text-violet-300 dark:border-violet-900' },
  { id: 'podium', label: 'Leaderboard', types: ['leaderboard_banner'],
    tone: 'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950 dark:text-amber-300 dark:border-amber-900' },
  /* "You earned 20 points", "Redemption approved", "Reward sent" -- all the
     same thing to a rep, and none of them a banner. */
  { id: 'points', label: 'Points & rewards', types: ['gamification', 'success'],
    tone: 'bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-950 dark:text-emerald-300 dark:border-emerald-900' },
  { id: 'announcement', label: 'Announcement', types: ['broadcast', 'announcement'],
    tone: 'bg-rose-100 text-rose-700 border-rose-200 dark:bg-rose-950 dark:text-rose-300 dark:border-rose-900' },
  { id: 'report', label: 'Report', types: ['report_delivery'],
    tone: 'bg-indigo-100 text-indigo-700 border-indigo-200 dark:bg-indigo-950 dark:text-indigo-300 dark:border-indigo-900' },
  { id: 'alert', label: 'Alert', types: ['beat_coverage_alert', 'security_alert', 'order_status'],
    tone: 'bg-orange-100 text-orange-700 border-orange-200 dark:bg-orange-950 dark:text-orange-300 dark:border-orange-900' },
  { id: 'record', label: 'Record change', types: ['RECORD_CREATED', 'RECORD_UPDATED'],
    tone: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-900 dark:text-slate-300 dark:border-slate-800' },
  /* `info` is the app talking about itself -- "Day Auto-Closed", test fires.
     It is not an announcement somebody wrote. */
  { id: 'system', label: 'System', types: ['info'],
    tone: 'bg-sky-100 text-sky-700 border-sky-200 dark:bg-sky-950 dark:text-sky-300 dark:border-sky-900' },
];

const OTHER: Kind = {
  id: 'other', label: 'Other', types: [],
  tone: 'bg-muted text-muted-foreground border-border',
};

/** Every raw type that is accounted for, for an "everything else" query. */
export const KNOWN_TYPES = KINDS.flatMap(k => k.types);

export const kindOf = (type?: string | null): string =>
  KINDS.find(k => k.types.includes(type ?? ''))?.id ?? 'other';

export const kindMeta = (id: string): Kind =>
  KINDS.find(k => k.id === id) ?? OTHER;

export const kindLabel = (id: string): string => kindMeta(id).label;

export const kindTone = (id: string): string => kindMeta(id).tone;
