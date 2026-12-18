/**
 * The vocabulary of a scoreboard banner.
 *
 * Kept apart from the components because the admin screen, the reader's banner
 * and the CSV export all have to describe a metric the same way. A board that
 * says "Order value" in one place and "revenue" in another is two features as
 * far as the person reading it is concerned.
 */

export type Metric =
  | 'gamification_points'
  | 'target_achievement'
  | 'new_retailers'
  | 'orders_placed'
  | 'order_value'
  | 'collection_value';

export type Period = 'this_week' | 'last_week' | 'this_month' | 'last_month' | 'last_30_days';

export const METRICS: Array<{
  id: Metric; label: string; unit: string; help: string;
}> = [
  { id: 'gamification_points', label: 'Gamification points', unit: 'pts',
    help: 'Points earned in the period. The classic leaderboard.' },
  { id: 'target_achievement', label: 'Target achievement', unit: '%',
    help: 'How close each person got to their target. Counts their best target in the period, not the sum.' },
  { id: 'new_retailers', label: 'New retailers added', unit: '',
    help: 'Retailers created in the period, credited to whoever added them.' },
  { id: 'orders_placed', label: 'Orders placed', unit: '',
    help: 'How many orders each person raised.' },
  { id: 'order_value', label: 'Order value', unit: '₹',
    help: 'The value of those orders, not the count.' },
  { id: 'collection_value', label: 'Payment collected', unit: '₹',
    help: 'Money actually collected from retailers, credited to whoever took it.' },
];

export const PERIODS: Array<{ id: Period; label: string }> = [
  { id: 'this_week', label: 'This week' },
  { id: 'last_week', label: 'Last week' },
  { id: 'this_month', label: 'This month' },
  { id: 'last_month', label: 'Last month' },
  { id: 'last_30_days', label: 'Last 30 days' },
];

export const metricLabel = (m: string) =>
  METRICS.find(x => x.id === m)?.label ?? m;

export const periodLabel = (p: string) =>
  PERIODS.find(x => x.id === p)?.label ?? p;

/** One score, written the way that metric is normally read. */
export function formatValue(metric: string, value: number | string | null): string {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return '0';
  switch (metric) {
    case 'order_value':
    case 'collection_value':
      // Whole rupees: a board is read at a glance, and the paise never matter.
      return '₹' + Math.round(n).toLocaleString('en-IN');
    case 'target_achievement':
      // One decimal, because the gap between 99.4% and 100% is the whole point.
      return n.toFixed(1) + '%';
    case 'gamification_points':
      return Math.round(n).toLocaleString('en-IN') + ' pts';
    default:
      return Math.round(n).toLocaleString('en-IN');
  }
}

/** "Top 5", or the honest version when the board shows everyone. */
export const boardSizeLabel = (n: number) =>
  !n || n <= 0 ? 'Everyone, scrolling' : `Top ${n}`;
