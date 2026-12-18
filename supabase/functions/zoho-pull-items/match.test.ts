import { assertEquals } from 'jsr:@std/assert@1';
import { buildPullPlan, type AppProduct, type ZohoItem } from './match.ts';

const item = (o: Partial<ZohoItem>): ZohoItem => ({ item_id: 'z1', name: 'WOOD', rate: 20000, status: 'active', ...o });
const prod = (o: Partial<AppProduct>): AppProduct => ({ id: 'p1', name: 'Wood', sku: null, rate: 100, zoho_item_id: null, ...o });

Deno.test('exact name match (case-insensitive) links and takes the Zoho rate', () => {
  const [r] = buildPullPlan([item({})], [prod({})]);
  assertEquals([r.action, r.match, r.product_id, r.new_rate, r.will_link], ['update', 'name', 'p1', 20000, true]);
});

Deno.test('already linked product with same rate is no change', () => {
  const [r] = buildPullPlan([item({})], [prod({ zoho_item_id: 'z1', rate: 20000, name: 'Different' })]);
  assertEquals([r.action, r.match], ['no_change', 'linked']);
});

Deno.test('SKU match wins over name match', () => {
  const rows = buildPullPlan([item({ sku: 'SKU-9' })], [prod({ id: 'byName' }), prod({ id: 'bySku', name: 'X', sku: 'sku-9' })]);
  assertEquals([rows[0].product_id, rows[0].match], ['bySku', 'sku']);
});

Deno.test('two products with the same name are ambiguous, nothing changes', () => {
  const [r] = buildPullPlan([item({})], [prod({ id: 'a' }), prod({ id: 'b' })]);
  assertEquals([r.action, r.product_id], ['ambiguous', null]);
});

Deno.test('no matching product is unmatched (never auto-created)', () => {
  const [r] = buildPullPlan([item({ name: 'Unknown' })], [prod({})]);
  assertEquals([r.action, r.product_id], ['unmatched', null]);
});

Deno.test('inactive Zoho item never changes the product', () => {
  const [r] = buildPullPlan([item({ status: 'inactive' })], [prod({})]);
  assertEquals([r.action, r.new_rate], ['inactive_in_zoho', null]);
});

Deno.test('product linked to another Zoho item is not re-matched by name', () => {
  const [r] = buildPullPlan([item({ item_id: 'z2' })], [prod({ zoho_item_id: 'z1' })]);
  assertEquals(r.action, 'unmatched');
});

Deno.test('zero Zoho rate links without wiping the app rate', () => {
  const [r] = buildPullPlan([item({ rate: 0 })], [prod({})]);
  assertEquals([r.action, r.new_rate], ['link', null]);
});
