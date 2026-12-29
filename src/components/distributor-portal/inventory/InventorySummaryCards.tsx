import { Package, Lock, Truck, AlertOctagon, CalendarX, CalendarClock, Hourglass } from 'lucide-react';
import { cn } from '@/lib/utils';
import { NEAR_EXPIRY_DAYS } from './expiry';

/**
 * Where a distributor's stock is sitting, right now.
 *
 * Every unit of stock they own is in exactly one of five states, so the cards
 * are a breakdown of one total rather than five unrelated figures. Showing the
 * total above them is what makes that readable: "you hold 80.72 kg, of which
 * 61.2 is sellable" is a sentence; five numbers in a row is a quiz.
 *
 * Near expiry is the exception: it is a slice OF Available, not a state beside
 * it, so it is excluded from the owned total -- folding it in would count the
 * same stock twice and make the parts exceed the whole. It is printed inside
 * the Available card, which is where it actually lives. As a sixth card it
 * stranded itself on a row of its own with four empty columns beside it, so a
 * deliberate distinction read as a layout fault, and nothing on screen said
 * which number it was a slice of.
 *
 * Quantities are never added across units. 80.72 kg plus 20 pcs was being
 * printed as "100.72", a number with no unit and no meaning.
 */

interface UnitBucket {
  unit: string;
  available: number;
  reserved: number;
  damaged: number;
  expired: number;
  onVan: number;
  nearExpiry: number;
}

interface SummaryData {
  available: number;
  reserved: number;
  damaged: number;
  expired: number;
  /** Stock out on vans. Owned, but not sellable from the warehouse. */
  onVan?: number;
  /** Still sellable, but expiring within NEAR_EXPIRY_DAYS. A subset of
   *  available, never added to it. */
  nearExpiry?: number;
  /** Batches with no expiry date recorded. A count of batches, not a quantity. */
  undatedBatches?: number;
  /**
   * The unit every quantity on these cards is expressed in, when they share
   * one. Left undefined otherwise, because labelling a mixed total with either
   * unit would be the wrong kind of confident.
   */
  unit?: string;
  /** The same quantities split by the unit they are measured in. */
  byUnit?: UnitBucket[];
}

interface InventorySummaryCardsProps {
  data: SummaryData;
  loading?: boolean;
}

type MetricKey = 'available' | 'reserved' | 'onVan' | 'damaged' | 'expired' | 'nearExpiry';

const fmtQty = (v: number) =>
  (v || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });

const CARDS: Array<{
  key: MetricKey; label: string; hint: string; icon: typeof Package;
  tint: string; chip: string;
}> = [
  {
    key: 'available', label: 'Available', hint: 'Ready to sell, excludes expired', icon: Package,
    tint: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900',
    chip: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/60 dark:text-emerald-300',
  },
  {
    key: 'reserved', label: 'Reserved', hint: 'Committed to orders', icon: Lock,
    tint: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900',
    chip: 'bg-amber-100 text-amber-700 dark:bg-amber-900/60 dark:text-amber-300',
  },
  {
    key: 'onVan', label: 'On Vans', hint: 'Out on the road', icon: Truck,
    tint: 'bg-blue-50 text-blue-800 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-900',
    chip: 'bg-blue-100 text-blue-700 dark:bg-blue-900/60 dark:text-blue-300',
  },
  {
    key: 'damaged', label: 'Damaged', hint: 'Written off', icon: AlertOctagon,
    tint: 'bg-red-50 text-red-800 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-900',
    chip: 'bg-red-100 text-red-700 dark:bg-red-900/60 dark:text-red-300',
  },
  {
    key: 'expired', label: 'Expired', hint: 'Past expiry date', icon: CalendarX,
    tint: 'bg-slate-50 text-slate-700 border-slate-200 dark:bg-slate-900/60 dark:text-slate-300 dark:border-slate-800',
    chip: 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  },
];

const InventorySummaryCards = ({ data, loading }: InventorySummaryCardsProps) => {
  /* With more than one unit on screen there is no single total to show, so
     each card lists its units instead of printing their sum. */
  const buckets: UnitBucket[] = data.byUnit?.length
    ? data.byUnit
    : [{
        unit: data.unit ?? '',
        available: data.available, reserved: data.reserved,
        damaged: data.damaged, expired: data.expired, onVan: data.onVan ?? 0,
        nearExpiry: data.nearExpiry ?? 0,
      }];
  const multiUnit = buckets.length > 1;

  /** Everything owned, per unit — the five states are shares of this.
   *  nearExpiry is deliberately absent: it already sits inside available. */
  const owned = buckets.map((b) => ({
    unit: b.unit,
    total: b.available + b.reserved + b.damaged + b.expired + b.onVan,
  })).filter((o) => o.total !== 0);

  const valuesFor = (key: MetricKey) =>
    buckets.map((b) => ({ unit: b.unit, v: b[key] ?? 0 })).filter((x) => x.v !== 0);

  // A zero is not news. Draining the colour out of it lets the numbers that
  // matter carry the screen instead of competing with four bright noughts.
  const neutral = 'bg-muted/40 text-muted-foreground border-border';
  const neutralChip = 'bg-muted text-muted-foreground';

  /* A slice of Available, printed inside Available's card. */
  const nearExpiry = valuesFor('nearExpiry');

  const renderCard = (
    card: { key: MetricKey; label: string; hint: string; icon: typeof Package; tint: string; chip: string },
    extraClass?: string | false,
  ) => {
    const Icon = card.icon;
    const parts = valuesFor(card.key);
    const isZero = !loading && parts.length === 0;
    return (
      <div
        key={card.key}
        className={cn(
          'rounded-xl border px-3.5 py-3 transition-colors',
          /* Five cards in two columns leaves one stranded on a row of its
             own. On a phone Available takes the full width, so the other
             four sit as a clean 2x2 beneath the number that matters most. */
          extraClass || undefined,
          isZero ? neutral : card.tint,
        )}
      >
        <div className="flex items-center gap-2">
          <span className={cn('grid h-7 w-7 place-items-center rounded-lg',
            isZero ? neutralChip : card.chip)}>
            <Icon className="h-3.5 w-3.5" />
          </span>
          <span className="text-xs font-medium opacity-90">{card.label}</span>
        </div>

        <div className="mt-2 space-y-0.5">
          {loading ? (
            <div className="text-2xl font-bold leading-none">—</div>
          ) : parts.length === 0 ? (
            <div className="text-2xl font-bold leading-none tabular-nums">0</div>
          ) : parts.map((x) => (
            <div key={x.unit}
              className={cn(
                'flex items-baseline gap-1 font-bold leading-tight tabular-nums',
                multiUnit ? 'text-xl' : 'text-2xl',
              )}>
              <span>{fmtQty(x.v)}</span>
              {(x.unit || multiUnit) && (
                <span className="text-xs font-medium opacity-70">
                  {x.unit || 'units'}
                </span>
              )}
            </div>
          ))}
        </div>

        <div className="mt-1 text-[11px] opacity-70">{card.hint}</div>

        {/* Near expiry belongs to Available, so it is printed in Available's
            own card rather than beside it. Only when there is some: a zero
            here is not a fact worth a line. */}
        {card.key === 'available' && !loading && nearExpiry.length > 0 && (
          <div className="mt-2 flex items-start gap-1.5 border-t border-current/15 pt-1.5
                          text-[11px] font-medium text-orange-700 dark:text-orange-300">
            <Hourglass className="mt-px h-3 w-3 shrink-0" />
            <span>
              {nearExpiry.map((x, i) => (
                <span key={x.unit}>
                  {i > 0 && ', '}{fmtQty(x.v)} {x.unit || 'units'}
                </span>
              ))}
              {' '}expiring within {NEAR_EXPIRY_DAYS} days
            </span>
          </div>
        )}
      </div>
    );
  };


  return (
    <div className="space-y-3">
      {/* The total first, so the five cards below read as its parts. */}
      {!loading && owned.length > 0 && (
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <span className="text-xs text-muted-foreground">Stock you own</span>
          {owned.map((o) => (
            <span key={o.unit} className="text-lg font-bold tabular-nums">
              {fmtQty(o.total)}
              <span className="ml-1 text-xs font-medium text-muted-foreground">
                {o.unit || 'units'}
              </span>
            </span>
          ))}
          <span className="text-xs text-muted-foreground">
            — split across the five states below
          </span>
        </div>
      )}

      {/* Five states, five columns: no card is ever orphaned on its own row. */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {CARDS.map((card) => renderCard(card, card.key === 'available' && 'col-span-2 sm:col-span-1'))}
      </div>

      {/* A count of batches is not a quantity of stock, so it does not belong
          in a row of quantity cards -- where it also left a sixth card stranded
          alone on its own line. */}
      {!loading && (data.undatedBatches ?? 0) > 0 && (
        <div className="flex items-start gap-2 rounded-lg border border-orange-200 bg-orange-50 px-3 py-2 text-xs dark:border-orange-900 dark:bg-orange-950/40">
          <CalendarClock className="mt-px h-3.5 w-3.5 shrink-0 text-orange-600 dark:text-orange-400" />
          <span className="text-orange-900 dark:text-orange-200">
            <b>{data.undatedBatches}</b>{' '}
            {data.undatedBatches === 1 ? 'batch has' : 'batches have'} no expiry date recorded,
            so {data.undatedBatches === 1 ? 'it is' : 'they are'} used last under FEFO and can
            never appear as expired.
          </span>
        </div>
      )}
    </div>
  );
};

export default InventorySummaryCards;
