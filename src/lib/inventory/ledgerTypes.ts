/**
 * Reading the inventory ledger in plain English.
 *
 * distributor_inventory_transactions carries 13 different transaction_type
 * values written by different parts of the system over time, in mixed case and
 * with two names for the same thing (GRN and inward both mean goods receipt).
 * The ledger screen knew five values, four of which do not exist in the data,
 * so 93% of rows fell through to a yellow "Adjustment" badge and every filter
 * except one returned nothing.
 *
 * Everything that interprets a ledger row goes through here.
 */

/** What a movement is FOR. Rows are grouped and coloured by this, not by name. */
export type Family =
  | 'opening'    // the starting balance, not a movement anyone made
  | 'receipt'    // stock arriving from the company
  | 'issue'      // stock leaving to a retailer
  | 'transfer'   // stock moving between your own places (van, warehouse)
  | 'writeoff'   // stock destroyed, damaged or expired
  | 'correction' // a book change with no physical movement
  | 'other';

export interface TypeInfo { label: string; family: Family; hint: string }

const TYPES: Record<string, TypeInfo> = {
  OPENING_STOCK: { label: 'Opening stock', family: 'opening',
    hint: 'The balance this product started from.' },

  GRN: { label: 'Goods receipt', family: 'receipt',
    hint: 'Stock received from the company against a GRN.' },
  inward: { label: 'Goods receipt', family: 'receipt',
    hint: 'Stock received from the company against a GRN.' },
  primary_order: { label: 'Primary order', family: 'receipt',
    hint: 'Stock bought from the company on a primary order.' },

  DISPATCH: { label: 'Dispatched to retailer', family: 'issue',
    hint: 'Stock sent out against a packing list.' },

  VAN_LOADOUT: { label: 'Loaded onto van', family: 'transfer',
    hint: 'Stock moved from your godown onto a van. It is still yours.' },
  VAN_SETTLE: { label: 'Returned from van', family: 'transfer',
    hint: 'Unsold stock brought back off the van at day end.' },

  MARK_DAMAGED: { label: 'Marked damaged', family: 'writeoff',
    hint: 'Stock written off as damaged.' },
  MARK_EXPIRED: { label: 'Marked expired', family: 'writeoff',
    hint: 'Stock written off as expired.' },

  RECONCILIATION: { label: 'Reconciliation', family: 'correction',
    hint: 'A correction after a physical count.' },
  UOM_CORRECTION: { label: 'Unit correction', family: 'correction',
    hint: 'The same stock re-expressed in a different unit. Nothing physically moved.' },
  PRODUCT_MERGE: { label: 'Product merged', family: 'correction',
    hint: 'Stock moved when two product records were merged.' },
  RESERVE: { label: 'Reserved', family: 'correction',
    hint: 'Stock set aside for an order, not yet dispatched.' },
};

export function typeInfo(type: string | null | undefined): TypeInfo {
  if (!type) {
    // 11 rows carry no type at all. Saying so beats calling them adjustments.
    return { label: 'Not recorded', family: 'other',
      hint: 'This entry was written without a transaction type.' };
  }
  return TYPES[type] ?? {
    // Replaces EVERY underscore, unlike the old `.replace('_', ' ')`.
    label: type.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase()),
    family: 'other',
    hint: 'This entry type is not one the ledger knows about yet.',
  };
}

export const familyTone: Record<Family, string> = {
  opening: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  receipt: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
  issue: 'bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300',
  transfer: 'bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300',
  writeoff: 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300',
  correction: 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300',
  other: 'bg-muted text-muted-foreground',
};

export const familyLabel: Record<Family, string> = {
  opening: 'Opening', receipt: 'Received', issue: 'Dispatched',
  transfer: 'Van transfer', writeoff: 'Written off',
  correction: 'Correction', other: 'Other',
};

/**
 * Unit spellings, unified.
 *
 * The column holds GRAM, grams, pcs, piece and PIECE for two actual units.
 * Filtering or grouping on the raw value splits the same unit into three.
 */
export function normaliseUnit(unit: string | null | undefined): string {
  const u = (unit ?? '').trim().toLowerCase();
  if (u === '') return '';
  if (u === 'gram' || u === 'grams' || u === 'g') return 'g';
  if (u === 'kg' || u === 'kgs' || u === 'kilogram' || u === 'kilograms') return 'kg';
  if (u === 'pcs' || u === 'piece' || u === 'pieces' || u === 'pc') return 'pcs';
  return u;
}

const fmtNum = (n: number) =>
  Number(n).toLocaleString('en-IN', { maximumFractionDigits: 3 });

/**
 * A movement with its unit, and a kg reading when it is recorded in grams.
 *
 * Stock here is kept in grams, so a real day reads "10,000 g" -- a number
 * nobody can weigh against a 10 kg sack. 1 kg is 1000 g with no ambiguity, so
 * the kg form is offered alongside rather than replacing the recorded figure.
 */
export function formatQty(qty: number | null | undefined, unit: string | null | undefined): {
  main: string; aside: string | null;
} {
  if (qty === null || qty === undefined) return { main: '—', aside: null };
  const u = normaliseUnit(unit);
  const n = Number(qty);
  const main = `${n > 0 ? '+' : ''}${fmtNum(n)}${u ? ` ${u}` : ''}`;
  const aside = u === 'g' && Math.abs(n) >= 1000
    ? `${fmtNum(Math.abs(n) / 1000)} kg`
    : null;
  return { main, aside };
}

/** A balance is never signed with a +; it is a position, not a movement. */
export function formatBalance(qty: number | null | undefined, unit: string | null | undefined): string {
  if (qty === null || qty === undefined) return '—';
  const u = normaliseUnit(unit);
  return `${fmtNum(Number(qty))}${u ? ` ${u}` : ''}`;
}

/**
 * A reference a person can act on.
 *
 * The column holds things like "van:c748da9f-a742-4b0a-9e11-2fcb7a653199".
 * A UUID identifies a row to a database, not a van to a driver, so a known
 * van id is swapped for its registration number.
 */
export function formatReference(
  ref: string | null | undefined,
  vanNames: Record<string, string>,
): string {
  if (!ref) return '—';
  const m = /^van:([0-9a-f-]{36})$/i.exec(ref.trim());
  if (m) {
    const reg = vanNames[m[1].toLowerCase()];
    return reg ? `Van ${reg}` : 'Van day';
  }
  return ref;
}

/**
 * The note, with van ids swapped for registrations.
 *
 * Notes read "van e7ae24f3-02ee-41a4-82fa-d3d9a3d8cac3 2026-11-05: available
 * 2000, on van -2000, ...". The id is the only part identifying the van, and
 * it is the one part nobody can read.
 */
export function humaniseNotes(
  notes: string | null | undefined,
  vanNames: Record<string, string>,
): string {
  if (!notes) return '';
  return notes.replace(/\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/gi,
    (id) => vanNames[id.toLowerCase()] ?? id.slice(0, 8));
}
