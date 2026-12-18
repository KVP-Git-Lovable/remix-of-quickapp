// Pure matching rules for pulling Zoho items into app products (Zoho -> App only).
// Kept free of I/O so the rules can be unit tested.

export interface ZohoItem {
  item_id: string;
  name: string;
  sku?: string | null;
  rate?: number | null;
  status?: string | null;
  unit?: string | null;
}

export interface AppProduct {
  id: string;
  name: string | null;
  sku: string | null;
  rate: number | null;
  zoho_item_id: string | null;
}

export type MatchType = 'linked' | 'sku' | 'name';
export type PullAction =
  | 'update' // link (if needed) + new rate
  | 'link' // link only, rate already equal or Zoho has no rate
  | 'no_change'
  | 'unmatched'
  | 'ambiguous'
  | 'conflict'
  | 'inactive_in_zoho';

export interface PullRow {
  zoho_item_id: string;
  zoho_name: string;
  zoho_sku: string | null;
  zoho_rate: number | null;
  zoho_unit: string | null;
  zoho_status: string | null;
  product_id: string | null;
  product_name: string | null;
  match: MatchType | null;
  current_rate: number | null;
  new_rate: number | null;
  will_link: boolean;
  action: PullAction;
  note: string | null;
}

export const normalize = (s: string | null | undefined) =>
  (s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

const toRate = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

const sameRate = (a: number | null, b: number | null) =>
  a !== null && b !== null && Math.abs(a - b) < 0.005;

function index(products: AppProduct[], key: (p: AppProduct) => string) {
  const m = new Map<string, AppProduct[]>();
  for (const p of products) {
    const k = key(p);
    if (!k) continue;
    const list = m.get(k);
    if (list) list.push(p);
    else m.set(k, [p]);
  }
  return m;
}

export function buildPullPlan(items: ZohoItem[], products: AppProduct[]): PullRow[] {
  const byZohoId = new Map<string, AppProduct>();
  for (const p of products) if (p.zoho_item_id) byZohoId.set(String(p.zoho_item_id), p);
  const bySku = index(products, (p) => normalize(p.sku));
  const byName = index(products, (p) => normalize(p.name));
  const claimed = new Set<string>();

  return items.map((item) => {
    const itemId = String(item.item_id);
    const zohoRate = toRate(item.rate);
    const base: PullRow = {
      zoho_item_id: itemId,
      zoho_name: item.name ?? '',
      zoho_sku: item.sku ? String(item.sku) : null,
      zoho_rate: zohoRate,
      zoho_unit: item.unit ?? null,
      zoho_status: item.status ?? null,
      product_id: null,
      product_name: null,
      match: null,
      current_rate: null,
      new_rate: null,
      will_link: false,
      action: 'unmatched',
      note: null,
    };

    // A product already linked to a *different* Zoho item is never re-matched.
    const free = (list: AppProduct[] | undefined) =>
      (list ?? []).filter((p) => !p.zoho_item_id || String(p.zoho_item_id) === itemId);

    let product: AppProduct | null = byZohoId.get(itemId) ?? null;
    let match: MatchType | null = product ? 'linked' : null;

    if (!product) {
      const skuKey = normalize(item.sku);
      const skuHits = skuKey ? free(bySku.get(skuKey)) : [];
      if (skuHits.length === 1) {
        product = skuHits[0];
        match = 'sku';
      } else if (skuHits.length > 1) {
        return { ...base, action: 'ambiguous', note: `${skuHits.length} products share SKU "${item.sku}"` };
      } else {
        const nameHits = free(byName.get(normalize(item.name)));
        if (nameHits.length === 1) {
          product = nameHits[0];
          match = 'name';
        } else if (nameHits.length > 1) {
          return { ...base, action: 'ambiguous', note: `${nameHits.length} products share the name "${item.name}"` };
        }
      }
    }

    if (!product) return base;

    const row: PullRow = {
      ...base,
      product_id: product.id,
      product_name: product.name,
      match,
      current_rate: toRate(product.rate),
    };

    if (claimed.has(product.id)) {
      return { ...row, action: 'conflict', note: 'Another Zoho item already matched this product' };
    }
    claimed.add(product.id);

    if (normalize(item.status) !== 'active') {
      return { ...row, action: 'inactive_in_zoho', note: 'Item is inactive in Zoho; nothing changed' };
    }

    const willLink = match !== 'linked';
    const rateChanges = zohoRate !== null && zohoRate > 0 && !sameRate(zohoRate, row.current_rate);
    if (rateChanges) return { ...row, will_link: willLink, new_rate: zohoRate, action: 'update' };
    if (willLink) return { ...row, will_link: true, action: 'link' };
    return { ...row, action: 'no_change' };
  });
}

export function summarisePlan(rows: PullRow[]) {
  const counts: Record<PullAction, number> = {
    update: 0, link: 0, no_change: 0, unmatched: 0, ambiguous: 0, conflict: 0, inactive_in_zoho: 0,
  };
  for (const r of rows) counts[r.action] += 1;
  return { total: rows.length, ...counts };
}
