/**
 * The unit a product is sold in on the customer portal.
 *
 * Weight products are priced per KG, so "1" in the portal means 1 kg. Every
 * place that shows a portal price or saves a portal line asks here, so the
 * unit on screen is always the one the price belongs to.
 */
const WEIGHT = new Set(['kg', 'kgs', 'kilo', 'kilos', 'kilogram', 'kilograms', 'g', 'gm', 'gms', 'grm', 'gram', 'grams']);
const GRAM = new Set(['g', 'gram', 'grams']);

const clean = (unit?: string | null) => (unit ?? '').toLowerCase().trim();

/** The unit the product's rate is quoted in. */
export function portalUnit(productUnit?: string | null): string {
  const u = clean(productUnit);
  if (WEIGHT.has(u)) return 'KG';
  return u ? u.toUpperCase() : 'PC';
}

/**
 * The unit of a line. Grams stay grams, because the portal prices them per
 * gram. Any other unit on a weight product (the "PC" of older carts, "pieces"
 * from voice, "units" from an offer) is charged at the KG rate, so it is KG.
 */
export function portalLineUnit(lineUnit: string | null | undefined, productUnit: string | null | undefined): string {
  const sold = portalUnit(productUnit);
  if (sold !== 'KG') return lineUnit || sold;
  return GRAM.has(clean(lineUnit)) ? lineUnit! : 'KG';
}
