import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { computeQuote } from "../../supabase/functions/whatsapp-order-schemes/quote";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const fnSource = (text: string, name: string) => {
  const start = text.indexOf(`export function ${name}`);
  const end = text.indexOf("\n}", start);
  return text.slice(start, end + 2);
};

// A tiny in-memory stand-in for the database client (select / eq / neq / in / limit / maybeSingle).
function fakeClient(db: Record<string, any[]>) {
  return {
    from: (table: string) => {
      let rows = [...(db[table] || [])];
      const api: any = {
        select: () => api,
        eq: (c: string, v: any) => { rows = rows.filter(r => String(r[c]) === String(v)); return api; },
        neq: (c: string, v: any) => { rows = rows.filter(r => String(r[c]) !== String(v)); return api; },
        in: (c: string, v: any[]) => { rows = rows.filter(r => v.map(String).includes(String(r[c]))); return api; },
        limit: (n: number) => { rows = rows.slice(0, n); return api; },
        maybeSingle: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
        then: (ok: any, bad: any) => Promise.resolve({ data: rows, error: null }).then(ok, bad),
      };
      return api;
    },
  };
}

const product = (id: string, name: string, rate: number, grams: number | null) => ({ id, name, rate, unit: "piece", base_unit: null, net_weight_g: grams, net_volume_ml: null, category_id: "c1" });
const bogo = (id: string, name: string, buy: number, buyUnit: string, productId: string, free: number, freeUnit: string, freeProductId: string, extra: any = {}) => ({
  id, name, scheme_type: "buy_x_get_y_free", product_id: productId, buy_quantity: buy, buy_quantity_unit: buyUnit, free_quantity: free, free_quantity_unit: freeUnit,
  free_product_id: freeProductId, condition_quantity: 0, quantity_condition_type: "more_than", min_order_value: 0, start_date: "2020-01-01", end_date: "2999-12-31",
  is_active: true, applies_to: "both", applicability_type: "global", free_product_selection_mode: "fixed", free_product_source: "catalogue", is_first_order_only: false, ...extra,
});
const world = (over: Record<string, any[]> = {}) => ({
  retailers: [{ id: "r1", beat_id: null, territory_id: "t1", distributor_id: "d1", owner_id: "u1", user_id: "u1" }],
  beats: [], orders: [], scheme_applicability: [], product_variants: [], distributor_inventory: [],
  scheme_policy_config: [
    { policy_name: "max_schemes_per_order", policy_value: { value: 2 }, is_active: true },
    { policy_name: "allow_scheme_stacking", policy_value: { value: true, same_type_stacking: false }, is_active: true },
    { policy_name: "auto_apply_best_scheme", policy_value: { value: false }, is_active: true },
  ],
  products: [product("a1", "ADUKU 100G", 400, 100), product("a2", "ADRAK 40G", 319.05, 40), product("a3", "NOLEIGHT", 50, null)],
  product_schemes: [bogo("s1", "30kg offer", 30, "kg", "a1", 2, "kg", "a2"), bogo("s2", "2kg offer", 2, "kg", "a1", 100, "grams", "a1")],
  ...over,
});
const line = (productId: string, name: string, quantity: number, rate: number) => ({ product_id: productId, variant_id: null, product_name: name, quantity, rate, unit: "piece" });

describe("WhatsApp order schemes: kept the same as the app", () => {
  it("uses an exact copy of the app's scheme engine", () => {
    expect(read("../../supabase/functions/whatsapp-order-schemes/schemeEngine.ts")).toBe(read("./schemeEngine.ts"));
  });
  it("uses the app's own best-offer value and unit rules", () => {
    const appSide = read("./pitchSchemeSelection.ts");
    const botSide = read("../../supabase/functions/whatsapp-order-schemes/schemeSelection.ts");
    for (const name of ["monetarySchemeBenefit", "normalizeSchemeUnit"]) {
      expect(fnSource(botSide, name)).toBe(fnSource(appSide, name));
    }
  });
});

describe("WhatsApp order schemes: quote", () => {
  it("converts pieces to kg with the saved pack weight and gives the best scheme as free pieces", async () => {
    const q = await computeQuote(fakeClient(world()), "r1", [line("a1", "ADUKU 100G", 300, 400)]); // 300 x 100 g = 30 kg
    expect(q.applied.map(a => a.id)).toEqual(["s1"]); // same type: only the best one
    expect(q.freeLines).toHaveLength(1);
    expect(q.freeLines[0]).toMatchObject({ product_id: "a2", quantity: 50, unit: "piece", original_rate: 319.05 }); // 2 kg of 40 g packs
    expect(q.total).toBe(120000);
  });
  it("gives nothing below the scheme quantity", async () => {
    const q = await computeQuote(fakeClient(world()), "r1", [line("a1", "ADUKU 100G", 10, 400)]); // 1 kg
    expect(q.applied).toEqual([]);
  });
  it("does not count a line that has no saved pack weight for a weight scheme", async () => {
    const q = await computeQuote(fakeClient(world()), "r1", [line("a3", "NOLEIGHT", 5000, 50)]);
    expect(q.applied).toEqual([]);
  });
  it("leaves out a scheme whose free item is short in the distributor's stock and uses the next best", async () => {
    const db = world({ distributor_inventory: [{ distributor_id: "d1", product_id: "a2", variant_id: null, quantity: 10, reserved_quantity: 0, damaged_quantity: 0, expired_quantity: 0 }] });
    const q = await computeQuote(fakeClient(db), "r1", [line("a1", "ADUKU 100G", 300, 400)]);
    expect(q.applied.map(a => a.id)).toEqual(["s2"]);
    expect(q.notes.join(" ")).toContain("out of stock");
  });
  it("counts the ordered quantity of the same product against its stock", async () => {
    const db = world({ distributor_inventory: [{ distributor_id: "d1", product_id: "a1", variant_id: null, quantity: 20, reserved_quantity: 0, damaged_quantity: 0, expired_quantity: 0 }] });
    const q = await computeQuote(fakeClient(db), "r1", [line("a1", "ADUKU 100G", 20, 400)]); // ordered 20 + free 1 = 21 > 20
    expect(q.applied).toEqual([]);
  });
  it("does not treat an item the distributor does not track as out of stock", async () => {
    const q = await computeQuote(fakeClient(world()), "r1", [line("a1", "ADUKU 100G", 20, 400)]);
    expect(q.applied.map(a => a.id)).toEqual(["s2"]);
  });
  it("never applies a scheme that needs the buyer to choose, and says the sales representative will confirm it", async () => {
    const db = world({ product_schemes: [bogo("s2", "2kg offer", 2, "kg", "a1", 100, "grams", "a1", { free_product_selection_mode: "user_choice" })] });
    const q = await computeQuote(fakeClient(db), "r1", [line("a1", "ADUKU 100G", 20, 400)]);
    expect(q.applied).toEqual([]);
    expect(q.notes.join(" ")).toContain("sales representative");
  });
  it("never applies a free quantity that is not a whole number of packs", async () => {
    const db = world({ product_schemes: [bogo("s2", "odd offer", 2, "kg", "a1", 150, "grams", "a1")] }); // 150 g of 100 g packs
    const q = await computeQuote(fakeClient(db), "r1", [line("a1", "ADUKU 100G", 20, 400)]);
    expect(q.applied).toEqual([]);
  });
  it("only applies schemes the retailer is targeted for", async () => {
    const db = world({
      product_schemes: [bogo("s1", "30kg offer", 30, "kg", "a1", 2, "kg", "a2", { applicability_type: "targeted" }), bogo("s2", "2kg offer", 2, "kg", "a1", 100, "grams", "a1")],
      scheme_applicability: [{ scheme_id: "s1", applicability_level: "retailer", entity_id: "someone-else" }],
    });
    expect((await computeQuote(fakeClient(db), "r1", [line("a1", "ADUKU 100G", 300, 400)])).applied.map(a => a.id)).toEqual(["s2"]);
    db.scheme_applicability = [{ scheme_id: "s1", applicability_level: "retailer", entity_id: "r1" }];
    expect((await computeQuote(fakeClient(db), "r1", [line("a1", "ADUKU 100G", 300, 400)])).applied.map(a => a.id)).toEqual(["s1"]);
  });
  it("applies a percentage discount to the lines and keeps the total right", async () => {
    const pct = { id: "p1", name: "10% off", scheme_type: "percentage_discount", product_id: "a1", discount_percentage: 10, buy_quantity: null, condition_quantity: 5, quantity_condition_type: "gte", min_order_value: 0, start_date: "2020-01-01", end_date: "2999-12-31", is_active: true, applies_to: "both", applicability_type: "global", is_first_order_only: false };
    const q = await computeQuote(fakeClient(world({ product_schemes: [pct] })), "r1", [line("a1", "ADUKU 100G", 10, 400), line("a2", "ADRAK 40G", 2, 319.05)]);
    expect(q.lineDiscounts).toEqual([400, 0]);
    expect(q.discount).toBe(400);
    expect(q.total).toBe(Number((4000 + 638.1 - 400).toFixed(2)));
  });
  it("ignores the app's auto-apply switch: the best scheme is applied even when it is off", async () => {
    const q = await computeQuote(fakeClient(world()), "r1", [line("a1", "ADUKU 100G", 20, 400)]); // auto_apply_best_scheme is false in world()
    expect(q.applied).toHaveLength(1);
  });
});
