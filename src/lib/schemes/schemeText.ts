/**
 * Scheme wording, in one place.
 *
 * Every screen that showed a scheme used to carry its own version of this, and
 * they disagreed. The distributor portal's copy only handled the scheme types
 * 'discount' and 'buy_get' -- neither of which exists in the data -- so every
 * real scheme fell through to `scheme_type.replace('_', ' ')`, which replaces
 * only the FIRST underscore and printed "buy x_get_y_free" to distributors.
 *
 * These are the only scheme_type values in the database.
 */
export type SchemeTypeKey =
  | 'buy_x_get_y_free'
  | 'percentage_discount'
  | 'flat_discount'
  | 'tiered_discount'
  | 'bundle_combo'
  | 'category_wide_discount'
  | 'first_order_discount'
  | 'manual_per_unit_discount';

const TYPE_LABELS: Record<string, string> = {
  buy_x_get_y_free: 'Buy & get free',
  percentage_discount: 'Percentage off',
  flat_discount: 'Flat amount off',
  tiered_discount: 'Tiered discount',
  bundle_combo: 'Bundle combo',
  category_wide_discount: 'Category-wide discount',
  first_order_discount: 'First order discount',
  manual_per_unit_discount: 'Per-unit discount',
};

/** The scheme type as a human label, never a raw enum. */
export function schemeTypeLabel(type: string | null | undefined): string {
  if (!type) return 'Scheme';
  // A type we have not named yet still reads as words, not as an identifier:
  // replace EVERY underscore, which is the bug this function exists to kill.
  return TYPE_LABELS[type] ?? type.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

export interface SchemeLike {
  scheme_type?: string | null;
  buy_quantity?: number | null;
  buy_quantity_unit?: string | null;
  condition_quantity?: number | null;
  free_quantity?: number | null;
  discount_percentage?: number | null;
  discount_amount?: number | null;
  min_order_value?: number | null;
}

const num = (v: unknown) => Number(v ?? 0);

/** What the customer gets, as a phrase: "2 free", "10% off", "₹50 off". */
export function benefitText(s: SchemeLike): string {
  if (num(s.free_quantity) > 0) return `${num(s.free_quantity)} free`;
  if (num(s.discount_percentage) > 0) return `${num(s.discount_percentage)}% off`;
  if (num(s.discount_amount) > 0) return `₹${num(s.discount_amount).toLocaleString('en-IN')} off`;
  return 'benefit not set';
}

/** What they must do, as a phrase: "Buy 10 kg", or "No minimum". */
export function conditionText(s: SchemeLike): string {
  const thr = num(s.buy_quantity) || num(s.condition_quantity);
  if (thr > 0) return `Buy ${thr}${s.buy_quantity_unit ? ` ${s.buy_quantity_unit}` : ''}`;
  return 'No minimum';
}

/** Condition and benefit together: "Buy 10 kg → 2 free". */
export function offerText(s: SchemeLike): string {
  return `${conditionText(s)} → ${benefitText(s)}`;
}

/**
 * A minimum order value worth showing.
 *
 * Returns null when there is no real minimum. Callers must test against null
 * rather than rendering `{s.min_order_value && ...}`: min_order_value is 0 on
 * 20 of 21 schemes, and `{0 && <Badge/>}` renders a bare "0" into the page --
 * which is exactly the stray zero distributors were seeing next to every offer.
 */
export function minOrderValue(s: SchemeLike): number | null {
  const v = num(s.min_order_value);
  return v > 0 ? v : null;
}
