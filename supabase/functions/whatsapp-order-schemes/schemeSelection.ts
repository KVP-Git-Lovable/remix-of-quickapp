// Scheme selection for the WhatsApp bot. The scheme calculations themselves stay in schemeEngine.ts
// (an exact copy of src/utils/schemeEngine.ts, kept identical by a test).
// The functions below are copied from src/utils/pitchSchemeSelection.ts (the same "best offer" rule the app uses):
//   - normalizeSchemeUnit, monetarySchemeBenefit: unchanged
//   - pickSchemes: the same loop as selectHighestBenefitSchemes, but it takes benefits worked out per scheme,
//     because here every scheme is checked with the order lines converted into that scheme's own unit.
import { calculateOrderWithSchemes, isSchemeActive, isSchemeConditionMet, type ProductScheme, type SchemeItem, type ManualSchemeSelection } from "./schemeEngine.ts";

export interface SchemePolicies {
  maxSchemesPerOrder: number;
  allowSchemeStacking: boolean;
  sameTypeStacking: boolean;
}

export type FreeRateResolver = (productId: string, variantId: string | undefined, unit: string | undefined) => number | undefined;

export function normalizeSchemeUnit(unit: string): string {
  const u = unit.toLowerCase().replace(/\./g, "").trim();
  if (["pc", "pcs", "piece", "pieces"].includes(u)) return "pc";
  if (["g", "gm", "gram", "grams"].includes(u)) return "g";
  if (["kg", "kilogram", "kilograms"].includes(u)) return "kg";
  return u;
}

/** Compare real calculated savings, including free goods only when their rate is known. */
export function monetarySchemeBenefit(scheme: ProductScheme, items: SchemeItem[], resolveFreeRate?: FreeRateResolver, manual?: ManualSchemeSelection): number | null {
  const subtotal = items.reduce((sum, item) => sum + item.rate * item.quantity, 0);
  if (!isSchemeActive(scheme) || !isSchemeConditionMet(scheme, items, subtotal)) return 0;
  const result = calculateOrderWithSchemes(items, [scheme], [scheme.id], manual ? { [scheme.id]: manual } : {});
  if (scheme.free_product_selection_mode === "user_choice" && !manual?.chosenFreeProductId) return null;
  let benefit = result.totalDiscount;
  for (const offer of result.appliedSchemes) for (const free of offer.free_items || []) {
    const rate = free.original_rate && free.original_rate > 0 ? free.original_rate : free.product_id ? resolveFreeRate?.(free.product_id, free.variant_id, free.unit) : undefined;
    if (rate == null || !Number.isFinite(rate) || rate <= 0) return null;
    benefit += free.quantity * rate;
  }
  return benefit;
}

/** Highest benefit first, then the order policies (how many offers, stacking, same type, exclusion group). */
export function pickSchemes(ranked: { scheme: ProductScheme; benefit: number }[], policies: SchemePolicies): string[] {
  const sorted = ranked.filter(r => r.benefit > 0)
    .sort((a, b) => b.benefit - a.benefit || a.scheme.id.localeCompare(b.scheme.id));
  const max = policies.allowSchemeStacking ? Math.max(0, policies.maxSchemesPerOrder) : Math.min(1, policies.maxSchemesPerOrder);
  const selected: ProductScheme[] = [];
  for (const { scheme } of sorted) {
    if (selected.length >= max) break;
    if (selected.some(s => (!policies.sameTypeStacking && s.scheme_type === scheme.scheme_type) || (scheme.exclusion_group && s.exclusion_group === scheme.exclusion_group))) continue;
    selected.push(scheme);
  }
  return selected.map(s => s.id);
}
