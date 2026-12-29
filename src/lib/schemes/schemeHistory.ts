/**
 * Turning a scheme audit row into something a person can read.
 *
 * product_scheme_audit stores old_row/new_row as jsonb plus a changed_fields
 * array. On its own that is a diff, not a history: "discount_percentage:
 * 10 -> 5" tells a distributor nothing about whether their offer got worse.
 * These helpers say what changed in the words the scheme screens already use.
 */

export interface AuditRow {
  id: string;
  action: string | null;
  created_at: string;
  changed_fields: string[] | null;
  old_row: Record<string, any> | null;
  new_row: Record<string, any> | null;
  actor_user_id: string | null;
}

/** Fields worth reporting, and what to call them. Anything else is noise. */
const FIELD_LABELS: Record<string, string> = {
  name: 'Name',
  description: 'Description',
  scheme_type: 'Scheme type',
  is_active: 'Status',
  start_date: 'Start date',
  end_date: 'End date',
  buy_quantity: 'Buy quantity',
  buy_quantity_unit: 'Buy unit',
  free_quantity: 'Free quantity',
  discount_percentage: 'Discount %',
  discount_amount: 'Discount amount',
  min_order_value: 'Minimum order value',
  applicability_type: 'Targeting',
  applies_to: 'Trade level',
  show_in_portal: 'Shown to retailers',
  priority: 'Priority',
  product_id: 'Product',
  category_id: 'Category',
};

/**
 * Columns that change on every save without meaning anything, or that would
 * leak internals into a distributor-facing screen.
 */
const IGNORED = new Set(['updated_at', 'created_at', 'id', 'created_by', 'updated_by']);

const isDate = (f: string) => f.endsWith('_date');

function fmtValue(field: string, v: any): string {
  if (v === null || v === undefined || v === '') return 'not set';
  if (field === 'is_active') return v ? 'Active' : 'Inactive';
  if (field === 'show_in_portal') return v ? 'Yes' : 'No';
  if (field === 'discount_percentage') return `${v}%`;
  if (field === 'discount_amount' || field === 'min_order_value') {
    return `₹${Number(v).toLocaleString('en-IN')}`;
  }
  if (isDate(field)) {
    const d = new Date(String(v));
    return Number.isNaN(d.getTime()) ? String(v)
      : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  }
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return String(v);
}

export interface Change {
  field: string;
  label: string;
  from: string;
  to: string;
  /** True when the change makes the offer less generous to whoever earns it. */
  worse: boolean;
}

/** Did this change reduce what the customer gets? */
function isWorse(field: string, oldV: any, newV: any): boolean {
  const n = (x: any) => Number(x ?? 0);
  switch (field) {
    case 'discount_percentage':
    case 'discount_amount':
    case 'free_quantity':
      return n(newV) < n(oldV);
    // A HIGHER bar is harder to reach, so it is the worse direction.
    case 'buy_quantity':
    case 'min_order_value':
      return n(newV) > n(oldV);
    case 'is_active':
      return !!oldV && !newV;
    case 'end_date': {
      if (!oldV || !newV) return false;
      return new Date(String(newV)).getTime() < new Date(String(oldV)).getTime();
    }
    default:
      return false;
  }
}

/** The meaningful field changes in one audit row. */
export function changesOf(row: AuditRow): Change[] {
  const fields = (row.changed_fields ?? []).filter((f) => !IGNORED.has(f));
  return fields.map((f) => {
    const oldV = row.old_row?.[f];
    const newV = row.new_row?.[f];
    return {
      field: f,
      label: FIELD_LABELS[f] ?? f.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()),
      from: fmtValue(f, oldV),
      to: fmtValue(f, newV),
      worse: isWorse(f, oldV, newV),
    };
  });
}

/**
 * One line summarising the whole event.
 *
 * An INSERT is the scheme being created; a DELETE is it being removed. An
 * UPDATE that only flips is_active is worth naming as such, because
 * "Paused" reads very differently from "1 field changed".
 */
export function summarise(row: AuditRow): string {
  const action = (row.action ?? '').toUpperCase();
  if (action === 'INSERT' || action === 'CREATE') return 'Scheme created';
  if (action === 'DELETE') return 'Scheme deleted';

  const changes = changesOf(row);
  if (changes.length === 0) return 'Saved with no visible change';

  const activity = changes.find((c) => c.field === 'is_active');
  if (activity && changes.length === 1) {
    return activity.to === 'Active' ? 'Scheme activated' : 'Scheme paused';
  }
  if (changes.length === 1) return `${changes[0].label} changed`;
  return `${changes.length} fields changed`;
}
