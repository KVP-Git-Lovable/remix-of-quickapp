/**
 * How the retailer portal's cart is priced, as one function without any
 * database or browser call.
 *
 * It follows the cart screen (src/pages/customer-portal/CustomerCart.tsx)
 * step by step: price-book price by quantity slab, price per gram for gram
 * units, the first matching offer, GST on the amount after the offer.
 * The server prices a Pay Now request with an exact copy of this file
 * (supabase/functions/_shared/zoho-payments/cartPricing.ts, guarded by
 * portalCartPricing.test.ts): edit this file, then copy it again.
 */
export interface PricingCartRow {
  id: string;
  product_id: string;
  quantity: number;
  unit: string | null;
}

export interface PricingProduct {
  id: string;
  name: string | null;
  rate: number | null;
  category_id: string | null;
  gst_percentage: number | null;
}

export interface PricingPriceRow {
  product_id: string;
  variant_id: string | null;
  min_quantity: number | null;
  price: number;
  currency: string | null;
}

export interface PricingScheme {
  id: string;
  name: string;
  product_id: string | null;
  category_id: string | null;
  condition_quantity: number | null;
  buy_quantity: number | null;
  discount_percentage: number | null;
  discount_amount: number | null;
  start_date: string | null;
  end_date: string | null;
}

export interface PricedLine {
  cart_id: string;
  product_id: string;
  name: string;
  quantity: number;
  unit: string | null;
  unit_price: number;
  line_subtotal: number;
  discount: number;
  scheme_id: string | null;
  gst_percentage: number;
  tax: number;
}

export interface CartPricing {
  lines: PricedLine[];
  /** Products in the cart that no longer exist; such a cart is never charged. */
  missing: string[];
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
  currency: string;
}

export const isGramUnit = (unit: string | null | undefined): boolean => {
  const u = (unit || '').toLowerCase().trim();
  return u === 'grams' || u === 'g' || u === 'gram';
};

export const convertedPrice = (price: number, unit: string | null | undefined): number =>
  isGramUnit(unit) ? price / 1000 : price;

export const roundMoney = (n: number): number => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/** Two amounts are the same when they differ by no more than one paisa. */
export const sameMoney = (a: number, b: number): boolean =>
  Math.abs(roundMoney(a) - roundMoney(b)) <= 0.01 + 1e-9;

/** The price-book row for a product without a variant: the highest slab the quantity reaches. */
export function pickPrice(
  rows: PricingPriceRow[],
  productId: string,
  quantity: number,
): PricingPriceRow | null {
  const qty = Number(quantity) > 0 ? Number(quantity) : 1;
  let best: PricingPriceRow | null = null;
  for (const r of rows) {
    if (r.product_id !== productId) continue;
    if (r.variant_id !== null) continue;
    if (Number(r.min_quantity ?? 1) > qty) continue;
    if (!best || Number(r.min_quantity ?? 1) > Number(best.min_quantity ?? 1)) best = r;
  }
  return best;
}

/** Offers that run today. */
export function activeSchemes(schemes: PricingScheme[], now: Date): PricingScheme[] {
  return schemes.filter((s) => {
    if (s.start_date && now < new Date(s.start_date)) return false;
    if (s.end_date) {
      const end = new Date(s.end_date);
      end.setHours(23, 59, 59, 999);
      if (now > end) return false;
    }
    return true;
  });
}

export function schemeFor(
  schemes: PricingScheme[],
  productId: string,
  categoryId: string | null,
): PricingScheme | null {
  return (
    schemes.find(
      (s) =>
        s.product_id === productId ||
        (s.category_id && s.category_id === categoryId) ||
        (!s.product_id && !s.category_id),
    ) || null
  );
}

export function lineDiscount(scheme: PricingScheme | null, quantity: number, lineSubtotal: number): number {
  if (!scheme) return 0;
  const required = scheme.condition_quantity || scheme.buy_quantity || 0;
  if (required > 0 && quantity < required) return 0;
  if (scheme.discount_percentage) return lineSubtotal * (Number(scheme.discount_percentage) / 100);
  if (scheme.discount_amount) return Number(scheme.discount_amount);
  return 0;
}

export function priceCart(input: {
  cart: PricingCartRow[];
  products: PricingProduct[];
  prices: PricingPriceRow[];
  schemes: PricingScheme[];
  now: Date;
}): CartPricing {
  const products = new Map(input.products.map((p) => [p.id, p]));
  const schemes = activeSchemes(input.schemes, input.now);
  const lines: PricedLine[] = [];
  const missing: string[] = [];

  for (const row of input.cart) {
    const product = products.get(row.product_id);
    if (!product) {
      missing.push(row.product_id);
      continue;
    }
    const quantity = Number(row.quantity) || 0;
    const book = pickPrice(input.prices, row.product_id, quantity);
    const price = book ? Number(book.price) : Number(product.rate ?? 0);
    const unitPrice = convertedPrice(price, row.unit);
    const lineSubtotal = quantity * unitPrice;
    const scheme = schemeFor(schemes, row.product_id, product.category_id ?? null);
    const discount = lineDiscount(scheme, quantity, lineSubtotal);
    const gst = Number(product.gst_percentage ?? 0) || 0;
    const taxable = Math.max(0, lineSubtotal - discount);
    lines.push({
      cart_id: row.id,
      product_id: row.product_id,
      name: product.name || 'Unknown Product',
      quantity,
      unit: row.unit,
      unit_price: unitPrice,
      line_subtotal: lineSubtotal,
      discount,
      scheme_id: discount > 0 && scheme ? scheme.id : null,
      gst_percentage: gst,
      tax: taxable * (gst / 100),
    });
  }

  const subtotal = lines.reduce((s, l) => s + l.line_subtotal, 0);
  const discount = lines.reduce((s, l) => s + l.discount, 0);
  const tax = lines.reduce((s, l) => s + l.tax, 0);
  return {
    lines,
    missing,
    subtotal,
    discount,
    tax,
    total: subtotal - discount + tax,
    currency: input.prices[0]?.currency || 'INR',
  };
}
