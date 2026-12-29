// Works out which schemes apply to a WhatsApp order, using the app's own scheme engine.
//   - Only schemes the retailer is eligible for are looked at (same targeting rules as the app).
//   - The best scheme is chosen by real money value (same rule as the app's Pitch and Cart),
//     within the company's scheme policy (how many schemes, stacking, same type).
//   - WhatsApp orders are in pieces, but schemes are often written in kg or g ("buy 30 kg, get 2 kg free").
//     The order lines are converted using the pack weight saved on the product. A line without a saved weight
//     is simply not counted for a weight scheme. Nothing is guessed.
//   - A scheme that needs a choice by the buyer, has a free item with no known value, or whose free quantity
//     is not a whole number of packs, is NOT applied. The retailer is told the sales representative will confirm it.
//   - Free goods are checked against the distributor's stock. If a tracked free item is short, that scheme is
//     left out and the next best one is used.
import { calculateOrderWithSchemes, isSchemeActive, isSchemeConditionMet, type ProductScheme, type SchemeItem } from "./schemeEngine.ts";
import { monetarySchemeBenefit, normalizeSchemeUnit, pickSchemes, type SchemePolicies } from "./schemeSelection.ts";

export interface QuoteInputItem {
  product_id: string;
  variant_id?: string | null;
  product_name: string;
  quantity: number;
  rate: number;
  unit: string;
}

export interface FreeLine {
  scheme_id: string;
  scheme_name: string;
  product_id: string;
  variant_id: string | null;
  product_name: string;
  quantity: number; // in the product's own selling unit (for example pieces)
  unit: string;
  original_rate: number; // price of one selling unit
  given_as: string; // how the scheme words it, for example "2 kg"
}

export interface AppliedOffer {
  id: string;
  name: string;
  scheme_type: string;
  discount_amount: number;
  free_lines: FreeLine[];
}

export interface Quote {
  subtotal: number;
  discount: number;
  total: number;
  applied: AppliedOffer[];
  lineDiscounts: number[]; // money off each ordered line, same order as the input items
  freeLines: FreeLine[];
  notes: string[];
}

interface Pack {
  name: string;
  rate: number;
  unit: string;
  grams: number | null;
  ml: number | null;
  categoryId: string | null;
}

const BOGO_TYPES = ['buy_x_get_y_free', 'buy_get_free'];
const DEFAULT_POLICIES: SchemePolicies = { maxSchemesPerOrder: 5, allowSchemeStacking: true, sameTypeStacking: false };
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const positive = (v: unknown): number | null => (Number(v) > 0 ? Number(v) : null);
const chunk = <T,>(list: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};

export function normalizeUnit(unit: string | null | undefined): string {
  const u = normalizeSchemeUnit(String(unit ?? ''));
  if (['l', 'ltr', 'ltrs', 'litre', 'litres', 'liter', 'liters'].includes(u)) return 'l';
  if (['ml', 'mls', 'milliliter', 'millilitre', 'milliliters', 'millilitres'].includes(u)) return 'ml';
  return u;
}

// Targeting: same rule as retailerSchemeEligible in src/hooks/useEligibleOrderSchemes.ts
interface Scope {
  retailerId: string;
  beatId: string | null;
  territoryId: string | null;
  distributorId: string | null;
  salespersonId: string | null;
  hasOrderedBefore: boolean;
  rows: { scheme_id: string; applicability_level: string; entity_id: string | null }[];
}
export function retailerSchemeEligible(scheme: ProductScheme, scope: Scope): boolean {
  if (scheme.is_first_order_only && scope.hasOrderedBefore) return false;
  if (!scheme.applicability_type || scheme.applicability_type === 'global') return true;
  return scope.rows.some(row => row.scheme_id === scheme.id && Boolean(row.entity_id) && (
    (row.applicability_level === 'retailer' && row.entity_id === scope.retailerId) ||
    (row.applicability_level === 'beat' && row.entity_id === scope.beatId) ||
    (row.applicability_level === 'territory' && row.entity_id === scope.territoryId) ||
    (row.applicability_level === 'distributor' && row.entity_id === scope.distributorId) ||
    (row.applicability_level === 'salesperson' && row.entity_id === scope.salespersonId)
  ));
}

async function loadPolicies(supabase: any): Promise<SchemePolicies> {
  const { data, error } = await supabase.from('scheme_policy_config').select('policy_name, policy_value').eq('is_active', true);
  if (error || !data || data.length === 0) return DEFAULT_POLICIES;
  const map: Record<string, any> = {};
  for (const p of data) map[p.policy_name] = p.policy_value;
  // The "auto apply" switch is deliberately not read: on WhatsApp the best scheme is always applied.
  return {
    maxSchemesPerOrder: map.max_schemes_per_order?.value ?? 5,
    allowSchemeStacking: map.allow_scheme_stacking?.value ?? true,
    sameTypeStacking: map.allow_scheme_stacking?.same_type_stacking ?? false,
  };
}

export async function computeQuote(supabase: any, retailerId: string, items: QuoteInputItem[]): Promise<Quote> {
  const subtotal = round2(items.reduce((s, i) => s + i.rate * i.quantity, 0));
  const empty = (notes: string[] = []): Quote => ({ subtotal, discount: 0, total: subtotal, applied: [], lineDiscounts: items.map(() => 0), freeLines: [], notes });
  if (items.length === 0) return empty();

  const { data: retailer } = await supabase
    .from('retailers').select('id, beat_id, territory_id, distributor_id, owner_id, user_id').eq('id', retailerId).maybeSingle();
  if (!retailer) return empty();

  const { data: schemeRows, error: schemeErr } = await supabase
    .from('product_schemes').select('*').in('applies_to', ['secondary', 'both']).eq('is_active', true);
  if (schemeErr) { console.error('Scheme load error:', schemeErr.message); return empty(); }
  const activeSchemes: ProductScheme[] = (schemeRows || []).filter((s: any) => isSchemeActive(s));
  if (activeSchemes.length === 0) return empty();

  // ── retailer targeting ──
  let beatId: string | null = null;
  if (retailer.beat_id) {
    const { data: beat } = await supabase.from('beats').select('id').eq('beat_id', retailer.beat_id).limit(1).maybeSingle();
    beatId = beat?.id || null;
  }
  const { data: previous } = await supabase.from('orders').select('id').eq('retailer_id', retailerId).neq('status', 'cancelled').limit(1);
  const targeted = activeSchemes.filter(s => s.applicability_type && s.applicability_type !== 'global').map(s => s.id);
  const rows: Scope['rows'] = [];
  for (const ids of chunk(targeted, 100)) {
    const { data } = await supabase.from('scheme_applicability').select('scheme_id, applicability_level, entity_id').in('scheme_id', ids);
    rows.push(...(data || []));
  }
  const scope: Scope = {
    retailerId, beatId, territoryId: retailer.territory_id ?? null, distributorId: retailer.distributor_id ?? null,
    salespersonId: retailer.owner_id || retailer.user_id || null, hasOrderedBefore: Boolean(previous?.length), rows,
  };
  const eligible = activeSchemes.filter(s => retailerSchemeEligible(s, scope));
  if (eligible.length === 0) return empty();

  // ── product master: pack weight, price, unit ──
  const productIds = [...new Set([...items.map(i => i.product_id), ...eligible.map(s => s.free_product_id).filter(Boolean) as string[]])];
  const variantIds = [...new Set([...items.map(i => i.variant_id).filter(Boolean) as string[], ...eligible.map(s => s.free_variant_id).filter(Boolean) as string[]])];
  const products = new Map<string, any>();
  for (const ids of chunk(productIds, 100)) {
    const { data } = await supabase.from('products').select('id, name, rate, unit, base_unit, net_weight_g, net_volume_ml, category_id').in('id', ids);
    for (const p of data || []) products.set(p.id, p);
  }
  const variants = new Map<string, any>();
  for (const ids of chunk(variantIds, 100)) {
    const { data } = await supabase.from('product_variants').select('id, product_id, variant_name, price, variant_weight_g, net_weight_g, net_volume_ml').in('id', ids);
    for (const v of data || []) variants.set(v.id, v);
  }
  const packOf = (productId: string | null | undefined, variantId?: string | null): Pack | null => {
    const p = productId ? products.get(productId) : null;
    if (!p) return null;
    const v = variantId ? variants.get(variantId) : null;
    if (variantId && !v) return null;
    const vRate = v ? Number(v.price) : NaN;
    return {
      name: v ? v.variant_name : p.name,
      rate: v ? (vRate > 0 ? vRate : Number(p.rate)) : Number(p.rate),
      unit: p.unit || 'piece',
      grams: v ? positive(v.variant_weight_g ?? v.net_weight_g) : positive(p.net_weight_g),
      ml: v ? positive(v.net_volume_ml) : positive(p.net_volume_ml),
      categoryId: p.category_id ?? null,
    };
  };
  // Names shown for free items come from the product master.
  for (const s of eligible) {
    if (s.free_product_id) s.free_product_name = packOf(s.free_product_id, s.free_variant_id)?.name || s.free_product_name;
  }

  // ── one order line expressed in a scheme's unit ──
  const gramsPerUnit = (unit: string, pack: Pack | null): number | null => {
    if (unit === 'kg') return 1000;
    if (unit === 'g') return 1;
    if (unit === 'pc') return pack?.grams ?? null;
    return null;
  };
  const mlPerUnit = (unit: string, pack: Pack | null): number | null => {
    if (unit === 'l') return 1000;
    if (unit === 'ml') return 1;
    if (unit === 'pc') return pack?.ml ?? null;
    return null;
  };
  const convertLine = (item: QuoteInputItem, pack: Pack | null, schemeUnit: string): { quantity: number; rate: number; unit: string } | null => {
    const itemUnit = normalizeUnit(item.unit);
    if (!schemeUnit || schemeUnit === itemUnit) return { quantity: item.quantity, rate: item.rate, unit: item.unit };
    let from: number | null = null;
    let to: number | null = null;
    if (schemeUnit === 'kg' || schemeUnit === 'g') { from = gramsPerUnit(itemUnit, pack); to = schemeUnit === 'kg' ? 1000 : 1; }
    else if (schemeUnit === 'l' || schemeUnit === 'ml') { from = mlPerUnit(itemUnit, pack); to = schemeUnit === 'l' ? 1000 : 1; }
    if (from == null || to == null) return null;
    const factor = from / to; // schemeUnits per one ordered unit
    return { quantity: item.quantity * factor, rate: item.rate / factor, unit: schemeUnit };
  };
  const itemsForScheme = (scheme: ProductScheme): SchemeItem[] => {
    const schemeUnit = scheme.buy_quantity_unit ? normalizeUnit(scheme.buy_quantity_unit) : '';
    const out: SchemeItem[] = [];
    items.forEach((item, index) => {
      const pack = packOf(item.product_id, item.variant_id);
      const conv = convertLine(item, pack, schemeUnit);
      if (!conv) return; // this line cannot be measured in the scheme's unit: it does not count
      out.push({
        id: String(index), product_id: item.product_id, variant_id: item.variant_id ?? undefined,
        quantity: conv.quantity, rate: conv.rate, name: item.product_name, category_id: pack?.categoryId ?? null, unit: conv.unit,
      });
    });
    return out;
  };

  // ── free goods: how many selling units, and their value ──
  // How many of the free product's own selling units a free quantity written in `unit` makes. null = not a whole number / unknown.
  const freeUnits = (quantity: number, unit: string | null | undefined, pack: Pack): number | null => {
    const u = normalizeUnit(unit);
    if (!u || !(quantity > 0)) return null;
    const own = normalizeUnit(pack.unit);
    let units: number | null = null;
    if (u === own) units = quantity;
    else if (own === 'pc') {
      const per = (u === 'kg' || u === 'g') ? pack.grams : (u === 'l' || u === 'ml') ? pack.ml : null;
      const amount = u === 'kg' || u === 'l' ? quantity * 1000 : (u === 'g' || u === 'ml') ? quantity : null;
      units = per != null && amount != null ? amount / per : null;
    } else if ((own === 'kg' || own === 'g') && (u === 'kg' || u === 'g')) {
      units = u === own ? quantity : own === 'kg' ? quantity / 1000 : quantity * 1000;
    }
    if (units == null || !Number.isFinite(units)) return null;
    const whole = Math.round(units);
    return Math.abs(units - whole) < 1e-6 && whole > 0 ? whole : null;
  };
  // Price of one `unit` of the free product (what the engine asks for).
  const resolveFreeRate = (productId: string, variantId: string | undefined, unit: string | undefined): number | undefined => {
    const pack = packOf(productId, variantId ?? null);
    if (!pack || !(pack.rate > 0)) return undefined;
    const u = normalizeUnit(unit);
    const own = normalizeUnit(pack.unit);
    if (!u || u === own) return pack.rate;
    if (own === 'pc') {
      if (u === 'kg' && pack.grams) return pack.rate * 1000 / pack.grams;
      if (u === 'g' && pack.grams) return pack.rate / pack.grams;
      if (u === 'l' && pack.ml) return pack.rate * 1000 / pack.ml;
      if (u === 'ml' && pack.ml) return pack.rate / pack.ml;
      return undefined;
    }
    if (own === 'kg' && u === 'g') return pack.rate / 1000;
    if (own === 'g' && u === 'kg') return pack.rate * 1000;
    return undefined;
  };

  // ── distributor stock for free items ──
  const stock = new Map<string, number>(); // key -> free quantity, only for tracked items
  const freeProductIds = [...new Set(eligible.filter(s => BOGO_TYPES.includes(s.scheme_type) && s.free_product_id).map(s => s.free_product_id as string))];
  if (scope.distributorId && freeProductIds.length > 0) {
    const { data, error } = await supabase.from('distributor_inventory')
      .select('product_id, variant_id, quantity, reserved_quantity, damaged_quantity, expired_quantity')
      .eq('distributor_id', scope.distributorId).in('product_id', freeProductIds);
    if (error) console.error('Free item stock lookup error:', error.message);
    for (const row of data || []) {
      const key = `${row.product_id}__${row.variant_id ?? 'none'}`;
      const free = Number(row.quantity || 0) - Number(row.reserved_quantity || 0) - Number(row.damaged_quantity || 0) - Number(row.expired_quantity || 0);
      stock.set(key, (stock.get(key) ?? 0) + free);
    }
  }

  // ── rank every scheme ──
  const notes: string[] = [];
  const manualNames = new Set<string>();
  const ranked: { scheme: ProductScheme; benefit: number }[] = [];
  const itemsByScheme = new Map<string, SchemeItem[]>();
  for (const scheme of eligible) {
    const sItems = itemsForScheme(scheme);
    if (sItems.length === 0) continue;
    itemsByScheme.set(scheme.id, sItems);
    const sSubtotal = sItems.reduce((s, i) => s + i.rate * i.quantity, 0);

    // Needs a person to decide or to value something: never applied here.
    let manualOnly = scheme.scheme_type === 'manual_per_unit_discount';
    if (BOGO_TYPES.includes(scheme.scheme_type)) {
      const freePack = scheme.free_product_id ? packOf(scheme.free_product_id, scheme.free_variant_id) : null;
      if (scheme.free_product_selection_mode === 'user_choice' || scheme.free_product_source === 'other' || !freePack
        || freeUnits(Number(scheme.free_quantity), scheme.free_quantity_unit, freePack) == null) manualOnly = true;
    }
    if (manualOnly) {
      if (isSchemeConditionMet(scheme, sItems, sSubtotal)) manualNames.add(scheme.name);
      continue;
    }
    const benefit = monetarySchemeBenefit(scheme, sItems, resolveFreeRate);
    if (benefit == null) {
      if (isSchemeConditionMet(scheme, sItems, sSubtotal)) manualNames.add(scheme.name);
      continue;
    }
    if (benefit > 0) ranked.push({ scheme, benefit });
  }

  // ── pick the best within policy, leaving out schemes whose free item is short in stock ──
  const policies = await loadPolicies(supabase);
  const orderedUnits = (productId: string, variantId: string | null | undefined) => items
    .filter(i => i.product_id === productId && (i.variant_id ?? null) === (variantId ?? null))
    .reduce((s, i) => s + i.quantity, 0);
  const stockShort = (scheme: ProductScheme): boolean => {
    if (!BOGO_TYPES.includes(scheme.scheme_type) || !scheme.free_product_id) return false;
    const available = stock.get(`${scheme.free_product_id}__${scheme.free_variant_id ?? 'none'}`);
    if (available === undefined) return false; // not tracked by the distributor: not treated as out of stock
    const pack = packOf(scheme.free_product_id, scheme.free_variant_id);
    const free = pack ? freeUnits(Number(scheme.free_quantity), scheme.free_quantity_unit, pack) : null;
    if (free == null) return true;
    return available < free + orderedUnits(scheme.free_product_id, scheme.free_variant_id);
  };
  const excluded = new Set<string>();
  let selectedIds: string[] = [];
  for (let attempt = 0; attempt < 6; attempt++) {
    selectedIds = pickSchemes(ranked.filter(r => !excluded.has(r.scheme.id)), policies);
    const short = selectedIds.filter(id => stockShort(ranked.find(r => r.scheme.id === id)!.scheme));
    if (short.length === 0) break;
    for (const id of short) {
      excluded.add(id);
      const name = ranked.find(r => r.scheme.id === id)!.scheme.name;
      notes.push(`🎁 *${name}* could not be applied because the free item is out of stock.`);
    }
  }

  // ── final numbers, from the engine ──
  const lineDiscounts = items.map(() => 0);
  const applied: AppliedOffer[] = [];
  for (const id of selectedIds) {
    const scheme = ranked.find(r => r.scheme.id === id)!.scheme;
    const result = calculateOrderWithSchemes(itemsByScheme.get(id)!, [scheme], [id], {});
    const offer = result.appliedSchemes[0];
    if (!offer) continue;
    for (const [index, amount] of Object.entries(result.itemDiscounts)) lineDiscounts[Number(index)] += amount;
    const freeLines: FreeLine[] = [];
    for (const free of offer.free_items || []) {
      const pack = free.product_id ? packOf(free.product_id, free.variant_id ?? null) : null;
      const quantity = pack ? freeUnits(free.quantity, free.unit, pack) : null;
      if (!pack || quantity == null || !free.product_id) continue;
      freeLines.push({
        scheme_id: scheme.id, scheme_name: scheme.name, product_id: free.product_id, variant_id: free.variant_id ?? null,
        product_name: pack.name, quantity, unit: pack.unit, original_rate: pack.rate,
        given_as: `${free.quantity} ${free.unit || ''}`.trim(),
      });
    }
    applied.push({ id: scheme.id, name: scheme.name, scheme_type: scheme.scheme_type, discount_amount: round2(offer.discount_amount), free_lines: freeLines });
  }
  // A line can never go below zero.
  items.forEach((item, index) => { lineDiscounts[index] = round2(Math.min(item.rate * item.quantity, lineDiscounts[index])); });
  const discount = round2(lineDiscounts.reduce((s, d) => s + d, 0));
  const appliedNames = new Set(applied.map(a => a.name));
  for (const name of manualNames) {
    if (!appliedNames.has(name)) notes.push(`ℹ️ The scheme *${name}* may apply to this order. Your sales representative will confirm it.`);
  }
  return { subtotal, discount, total: round2(subtotal - discount), applied, lineDiscounts, freeLines: applied.flatMap(a => a.free_lines), notes };
}
