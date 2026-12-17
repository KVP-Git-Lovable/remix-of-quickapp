// Products written to TallyPrime as stock items (schema.ts, section I).
// Simulated cloud and simulated TallyPrime; every name and value is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { TallyAgent } from "../src/agent.ts";
import { MemoryStateStore } from "../src/state.ts";
import { readStockItem, validHsn } from "../src/tally/stockItem.ts";
import { parseXml } from "../src/tally/xml.ts";
import { MemoryTokenStore } from "../src/tokenStore.ts";
import { captureLogger, FakeClassicBackend, FakeTally, itemDetailsXml, PAIRING_CODE, testConfig } from "./helpers.ts";

async function paired() {
  const backend = new FakeClassicBackend();
  const tally = new FakeTally();
  const agent = new TallyAgent({
    config: testConfig(), tokenStore: new MemoryTokenStore(), stateStore: new MemoryStateStore(), logger: captureLogger().logger,
    fetch: backend.fetch, tallyFetch: (url, init) => tally.fetch(url, init), sleep: async () => {},
  });
  await agent.pair(PAIRING_CODE);
  let n = 0;
  /** Sends one product and returns QuickApp's view of the result. */
  const send = async (payload: Record<string, unknown>) => {
    const id = `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
    backend.queue.push({ id, record_type: "STOCK_ITEM", direction: "APP_TO_TALLY", payload: { action: "create", ...payload }, external_id: id });
    await agent.cycle();
    return backend.finished.get(id)!.body;
  };
  const stored = (name: string) => {
    const item = tally.stockItems.find((found) => found.name === name);
    assert.ok(item, `${name} is in TallyPrime`);
    return readStockItem(parseXml(itemDetailsXml([item])).children[1].children[1].children[0].children[0]);
  };
  /** What a pull tells QuickApp about one stock item. */
  const pulled = async (name: string) => {
    const id = `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
    backend.queue.push({ id, record_type: "RUN_SYNC", direction: "TALLY_TO_APP", payload: {}, external_id: null } as never);
    await agent.cycle();
    return backend.finished.get(id)!.body.pulled_records.find((record: any) => record.master_type === "STOCK_ITEM" && record.name === name);
  };
  return { tally, send, stored, pulled };
}

const TEA = {
  name: "Tea 250g", sku: "T250", product_number: "PN-7", description: "Strong & dark", parent_group: "Beverage", unit: "kg", unit_name: "Kilogram",
  alternate_unit: "Box", alternate_conversion: 5, hsn_code: "090230", gst_rate: 5, supply_type: "Goods", standard_price: 333.33, standard_cost: 210,
};
const today = () => { const d = new Date(); return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`; };
const count = (text: string | undefined, part: string) => (text ?? "").split(part).length - 1;

test("every field QuickApp has reaches the stock item, and group and units are created first", async () => {
  const { tally, send, stored } = await paired();
  const ack = await send(TEA);

  assert.equal(ack.status, "synced");
  assert.deepEqual(ack.tally_response.fields_not_sent, []);
  assert.deepEqual(ack.tally_response.fields_not_kept, []);
  assert.equal(ack.tally_response.new_item, true);
  assert.equal(ack.tally_response.created_stock_group, "Beverage");
  assert.equal(ack.tally_response.created_unit, "kg, Box");
  assert.deepEqual(stored("Tea 250g"), {
    parent: "Beverage", aliases: ["T250"], product_number: "PN-7", description: "Strong & dark", unit: "kg", alternate_unit: "Box", alternate_conversion: 5,
    hsn_code: "090230", gst_rate: 5, supply_type: "Goods", standard_price: 333.33, standard_cost: 210,
  });
  const xml = tally.imports.at(-1)!;
  assert.ok(xml.includes("<GSTAPPLICABLE>&#4; Applicable</GSTAPPLICABLE>"));
  assert.ok(xml.includes("<STATENAME>&#4; Any</STATENAME>"));
  assert.match(xml, /<GSTRATEDUTYHEAD>CGST<\/GSTRATEDUTYHEAD>.*?<GSTRATE>2.5<\/GSTRATE>/);
  assert.match(xml, /<STANDARDPRICELIST.LIST><DATE>20260401<\/DATE><RATE>333.33\/kg<\/RATE>/, "a first price applies from the day the books begin");
  assert.ok(tally.imports.some((body) => body.includes("<ORIGINALNAME>Kilogram</ORIGINALNAME>")));
});

test("what QuickApp leaves blank is neither sent nor erased", async () => {
  const { tally, send, stored } = await paired();
  await send(TEA);
  const ack = await send({ name: "Tea 250g", unit: "kg", sku: null, description: "", standard_price: 333.33 });

  assert.equal(ack.status, "synced");
  assert.equal(ack.tally_response.new_item, false);
  const xml = tally.imports.at(-1)!;
  for (const tag of ["DESCRIPTION", "HSNDETAILS", "GSTDETAILS", "STANDARDPRICELIST", "LANGUAGENAME", "GSTAPPLICABLE"]) assert.equal(xml.includes(tag), false, tag);
  assert.equal(stored("Tea 250g").hsn_code, "090230");
  assert.deepEqual(stored("Tea 250g").aliases, ["T250"]);
});

test("an HSN code that cannot be right is held back and reported; the rest of the product is stored", async () => {
  assert.equal(validHsn("90230"), null);
  assert.equal(validHsn("0902 30"), "090230");
  const { send, stored } = await paired();
  const ack = await send({ ...TEA, hsn_code: "90230" });
  assert.equal(ack.status, "synced");
  assert.deepEqual(ack.tally_response.fields_not_sent, ["hsn_code"]);
  assert.equal(stored("Tea 250g").hsn_code, null);
  assert.equal(stored("Tea 250g").gst_rate, 5);
});

test("a changed price or rate applies from today and keeps the earlier entry; an unchanged one is not repeated", async () => {
  const { tally, send, stored } = await paired();
  await send(TEA);
  await send({ name: "Tea 250g", unit: "kg", standard_price: 350, gst_rate: 18 });
  const item = tally.stockItems.find((found) => found.name === "Tea 250g")!;
  assert.equal(count(item.details!["STANDARDPRICELIST.LIST"], "<DATE>"), 2);
  assert.ok(item.details!["STANDARDPRICELIST.LIST"].includes(`<DATE>${today()}</DATE><RATE>350.00/kg</RATE>`));
  assert.ok(item.details!["STANDARDPRICELIST.LIST"].includes("333.33/kg"));
  assert.equal(stored("Tea 250g").gst_rate, 18);

  await send({ name: "Tea 250g", unit: "kg", standard_price: 360 });
  assert.equal(count(item.details!["STANDARDPRICELIST.LIST"], "<DATE>"), 2, "a second change on one day replaces the first");
  assert.equal(stored("Tea 250g").standard_price, 360);
});

test("what was set by hand in TallyPrime stays: aliases, group, unit", async () => {
  const { tally, send, stored } = await paired();
  await send(TEA);
  const item = tally.stockItems.find((found) => found.name === "Tea 250g")!;
  tally.stockGroups.push("Hot Drinks", "Drinks");
  item.parent = "Hot Drinks";
  item.details!["LANGUAGENAME.LIST"] = item.details!["LANGUAGENAME.LIST"].replace("<NAME>T250</NAME>", "<NAME>T250</NAME><NAME>By hand</NAME>");

  const ack = await send({ name: "Tea 250g", parent_group: "Drinks", previous_group: "Beverage", sku: "T251", previous_sku: "T250", unit: "Nos", standard_price: 12 });
  assert.equal(stored("Tea 250g").parent, "Hot Drinks");
  assert.deepEqual(stored("Tea 250g").aliases, ["By hand", "T251"]);
  assert.equal(stored("Tea 250g").unit, "kg");
  assert.deepEqual(ack.tally_response.fields_not_sent, ["unit", "standard_price"], "a price per another unit would be wrong");

  item.parent = "Beverage";
  await send({ name: "Tea 250g", parent_group: "Drinks", previous_group: "Beverage" });
  assert.equal(stored("Tea 250g").parent, "Drinks", "a product moved in QuickApp moves in TallyPrime too");
});

test("a renamed product is renamed, not added a second time; a name in use is refused", async () => {
  const { tally, send, stored } = await paired();
  await send(TEA);
  const ack = await send({ name: "Tea 250 g", previous_name: "Tea 250g" });
  assert.equal(ack.status, "synced");
  assert.deepEqual(tally.stockItems.map((item) => item.name), ["Widget", "Tea 250 g"]);
  assert.deepEqual(stored("Tea 250 g").aliases, ["T250"]);

  const refused = await send({ name: "Widget", previous_name: "Tea 250 g" });
  assert.equal(refused.status, "failed");
  assert.match(refused.error_message, /already has another stock item called "Widget"/);

  tally.ignoreRenames = true;
  const ignored = await send({ name: "Tea New", previous_name: "Tea 250 g" });
  assert.match(ignored.error_message, /did not rename "Tea 250 g" to "Tea New"/);
});

test("a detail TallyPrime drops without an error is reported, never assumed stored", async () => {
  const { tally, send } = await paired();
  tally.dropItemDetails = ["HSNDETAILS.LIST", "MAILINGNAME.LIST"];
  const ack = await send(TEA);
  assert.equal(ack.status, "synced");
  assert.deepEqual(ack.tally_response.fields_not_kept.sort(), ["hsn_code", "product_number"]);
  assert.equal(ack.tally_response.details_stored.includes("hsn_code"), false);
});

test("names with quotes, ampersands and other scripts survive", async () => {
  const { send, stored } = await paired();
  for (const name of ["Tea 5\" & Co's <A>", "ಚಹಾ 250g"]) {
    assert.equal((await send({ name, unit: "Nos", sku: `S-${name}` })).status, "synced");
    assert.deepEqual(stored(name).aliases, [`S-${name}`]);
  }
});

test("a pull reports an item as QuickApp wrote it, and leaves out what could be misread", async () => {
  const { tally, send, pulled } = await paired();
  await send(TEA);
  const record = await pulled("Tea 250g");
  assert.equal(record.parent_group, "Beverage");
  assert.deepEqual(record.metadata, {
    parent: "Beverage", aliases: ["T250"], product_number: "PN-7", description: "Strong & dark", unit: "kg", alternate_unit: "Box", alternate_conversion: 5,
    hsn_code: "090230", gst_rate: 5, supply_type: "Goods", standard_price: 333.33, standard_cost: 210,
  });
  const item = tally.stockItems.find((found) => found.name === "Tea 250g")!;
  item.details!["STANDARDPRICELIST.LIST"] = item.details!["STANDARDPRICELIST.LIST"].replace("333.33/kg", "1600.00/Box");
  item.details!["GSTDETAILS.LIST"] = item.details!["GSTDETAILS.LIST"].replace(/<GSTRATE>[^<]*/g, "<GSTRATE>0");
  const after = (await pulled("Tea 250g")).metadata;
  assert.equal(after.standard_price, null, "a price per box is not a price per kg");
  assert.equal(after.gst_rate, null);
});
