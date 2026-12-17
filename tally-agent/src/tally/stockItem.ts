// The details of a stock item: aliases, part number, description, units, HSN
// code, GST rate, standard price and cost. schema.ts, section I, lists the
// element names and what has been seen on a real TallyPrime.
//
// The same rules as for ledgers (ledgerDetails.ts): an item is read before it
// is written, dated sections are sent complete because the one that is sent
// replaces the stored one, and a blank in QuickApp never erases a value.
// A changed price, cost, GST rate or HSN code applies from today: entries
// saved in TallyPrime before keep what was true then.
import type { TallyClient } from "./client.ts";
import type { StockItemInput } from "./import.ts";
import { currentEntry, entries, leaf, meaningful, sameName, setChild, today } from "./ledgerDetails.ts";
import { oneStockItemCollection, STOCK_ITEM_DETAILS_COLLECTION } from "./schema.ts";
import { child, childrenOf, childText, type XmlNode } from "./xml.ts";

const GST = "GSTDETAILS.LIST";
const HSN = "HSNDETAILS.LIST";
const PRICE = "STANDARDPRICELIST.LIST";
const COST = "STANDARDCOSTLIST.LIST";
/** How TallyPrime says that the value is given on the item itself, not taken from its group or the company. */
const OWN_DETAILS = "Specify Details Here";

/** Field names shared with QuickApp's STOCK_ITEM jobs. */
export interface StockItemWanted {
  sku?: string | null;
  /** The SKU TallyPrime holds now, when it changes: that alias is replaced. */
  previous_sku?: string | null;
  barcode?: string | null;
  product_number?: string | null;
  description?: string | null;
  parent_group?: string | null;
  /** The group QuickApp put the item in before. An item moved by hand in TallyPrime stays where it is. */
  previous_group?: string | null;
  unit?: string | null;
  alternate_unit?: string | null;
  /** How many base units one alternate unit holds. */
  alternate_conversion?: number | null;
  hsn_code?: string | null;
  gst_rate?: number | null;
  supply_type?: string | null;
  standard_price?: number | null;
  standard_cost?: number | null;
}

export interface StockItemDetails {
  parent: string | null;
  aliases: string[];
  product_number: string | null;
  description: string | null;
  unit: string | null;
  alternate_unit: string | null;
  alternate_conversion: number | null;
  hsn_code: string | null;
  gst_rate: number | null;
  supply_type: string | null;
  standard_price: number | null;
  standard_cost: number | null;
}

export interface StockItemPlan {
  input: StockItemInput;
  /** What the item must show afterwards, for the fields this plan sets. */
  expected: Record<string, string | number>;
  /** Fields QuickApp named that are not sent, because the value is not usable or TallyPrime holds something that must not change. */
  notSent: string[];
}

/** 4, 6 or 8 digits, as GST law and TallyPrime have it. Never corrected: a missing leading zero is for a person to add. */
export function validHsn(value: string | null | undefined): string | null {
  const code = (value ?? "").replace(/\s+/g, "");
  return /^(\d{4}|\d{6}|\d{8})$/.test(code) ? code : null;
}

const numberIn = (text: string | null | undefined): number | null => {
  const match = /-?\d[\d,]*(?:\.\d+)?/.exec(text ?? "");
  const value = match ? Number(match[0].replace(/,/g, "")) : NaN;
  return Number.isFinite(value) ? value : null;
};
const same = (a: number | null, b: number) => a !== null && Math.abs(a - b) < 0.005;

const namesOf = (item: XmlNode | undefined): string[] =>
  childrenOf(child(child(item, "LANGUAGENAME.LIST"), "NAME.LIST"), "NAME").map((node) => node.text.trim()).filter(Boolean);

function storedRate(entry: XmlNode | undefined): number | null {
  for (const state of childrenOf(entry, "STATEWISEDETAILS.LIST")) {
    for (const rate of childrenOf(state, "RATEDETAILS.LIST")) {
      if (/^(igst|integrated tax)$/i.test(childText(rate, "GSTRATEDUTYHEAD") ?? "")) return numberIn(childText(rate, "GSTRATE"));
    }
  }
  return null;
}

export function readStockItem(item: XmlNode): StockItemDetails {
  const value = (name: string) => meaningful(childText(item, name));
  const parent = value("PARENT");
  return {
    parent: parent && !sameName(parent, "Primary") ? parent : null,
    aliases: namesOf(item).slice(1),
    product_number: meaningful(childrenOf(child(item, "MAILINGNAME.LIST"), "MAILINGNAME")[0]?.text),
    description: value("DESCRIPTION"),
    unit: value("BASEUNITS"), alternate_unit: value("ADDITIONALUNITS"), alternate_conversion: numberIn(childText(item, "CONVERSION")),
    hsn_code: meaningful(childText(currentEntry(item, HSN), "HSNCODE")),
    gst_rate: storedRate(currentEntry(item, GST)),
    supply_type: value("GSTTYPEOFSUPPLY"),
    standard_price: numberIn(childText(currentEntry(item, PRICE, "DATE"), "RATE")),
    standard_cost: numberIn(childText(currentEntry(item, COST, "DATE"), "RATE")),
  };
}

/**
 * Details of every stock item, by lower-cased name, as a pull reports them.
 * Never a quantity: the cloud would write it over QuickApp's own stock.
 * What QuickApp could misread is reported as blank: a rate of 0 (TallyPrime
 * shows it for "not given" too) and a price per another unit than the item's.
 */
export async function fetchStockItemDetails(client: TallyClient, company: string): Promise<Map<string, StockItemDetails>> {
  const found = new Map<string, StockItemDetails>();
  for (const { name, node } of await client.exportCollection(STOCK_ITEM_DETAILS_COLLECTION, company)) {
    if (!name) continue;
    const item = readStockItem(node);
    const perOwnUnit = (section: string) => {
      const per = /\/\s*(.+?)\s*$/.exec(childText(currentEntry(node, section, "DATE"), "RATE") ?? "")?.[1];
      return !per || (item.unit !== null && sameName(per, item.unit));
    };
    found.set(name.trim().toLowerCase(), {
      ...item, gst_rate: item.gst_rate || null,
      alternate_conversion: item.alternate_unit ? item.alternate_conversion || null : null,
      standard_price: perOwnUnit(PRICE) ? item.standard_price || null : null,
      standard_cost: perOwnUnit(COST) ? item.standard_cost || null : null,
    });
  }
  return found;
}

/** One stock item with its details, or null when TallyPrime has none of that name. */
export async function fetchStockItem(client: TallyClient, company: string, name: string): Promise<XmlNode | null> {
  const found = await client.exportCollection(oneStockItemCollection(name), company);
  return found.find((object) => object.name && sameName(object.name, name))?.node ?? null;
}

const branch = (name: string, children: XmlNode[], attrs: Record<string, string> = {}): XmlNode => ({ name, attrs, children, text: "" });

/** Works out what to send for one stock item. `existing` is the item as TallyPrime has it, or null when it is new. */
export async function planStockItem(
  base: { name: string; currentName?: string | null; action: "Create" | "Alter" },
  wanted: StockItemWanted, existing: XmlNode | null, booksFrom: () => Promise<string>,
): Promise<StockItemPlan> {
  const now = existing ? readStockItem(existing) : null;
  const expected: StockItemPlan["expected"] = {};
  const notSent: string[] = [];
  const nodes: XmlNode[] = [];
  const add = (field: string, value: string | number, ...node: XmlNode[]) => { expected[field] = value; nodes.push(...node); };

  // "Primary" is how QuickApp says "top level"; TallyPrime has no stock group of that name.
  const group = meaningful(wanted.parent_group);
  const wantedGroup = group && !sameName(group, "Primary") ? group : null;
  const movedHere = now?.parent && meaningful(wanted.previous_group) && sameName(now.parent, wanted.previous_group!);
  const parentGroup = now?.parent && !movedHere ? now.parent : wantedGroup ?? now?.parent ?? null;

  // TallyPrime does not let the unit of an item with entries be changed, and prices are per unit.
  const wantedUnit = meaningful(wanted.unit);
  const unitClash = Boolean(now?.unit && wantedUnit && !sameName(now.unit, wantedUnit));
  const unit = now?.unit ?? wantedUnit;
  if (unitClash) notSent.push("unit");
  else if (wantedUnit && !now?.unit) expected.unit = wantedUnit;

  const alternate = meaningful(wanted.alternate_unit);
  const conversion = wanted.alternate_conversion ?? null;
  if (alternate && !(now?.alternate_unit && sameName(now.alternate_unit, alternate) && conversion !== null && same(now.alternate_conversion, conversion))) {
    if (!unit || unitClash || sameName(alternate, unit) || !conversion || conversion <= 0 || now?.alternate_unit) notSent.push("alternate_unit");
    else add("alternate_unit", alternate, leaf("ADDITIONALUNITS", alternate), leaf("DENOMINATOR", "1"), leaf("CONVERSION", String(conversion)));
  }

  const description = meaningful(wanted.description);
  if (description && description !== now?.description) add("description", description, leaf("DESCRIPTION", description));
  const partNumber = meaningful(wanted.product_number);
  if (partNumber && partNumber !== now?.product_number) {
    add("product_number", partNumber, branch("MAILINGNAME.LIST", [leaf("MAILINGNAME", partNumber)], { TYPE: "String" }));
  }

  // SKU and barcode become aliases: further names the item is found by. Aliases set by hand stay.
  const held = now?.aliases ?? [];
  const isOwn = (text: string) => sameName(text, base.name);
  const dropped = meaningful(wanted.previous_sku);
  const aliases = held.filter((alias) => !(dropped && meaningful(wanted.sku) && sameName(alias, dropped)));
  for (const field of ["sku", "barcode"] as const) {
    const text = meaningful(wanted[field]);
    if (!text || isOwn(text)) continue;
    if (!held.some((alias) => sameName(alias, text))) expected[field] = text;
    if (!aliases.some((alias) => sameName(alias, text))) aliases.push(text);
  }
  const renamed = Boolean(base.currentName && base.currentName !== base.name);
  if (aliases.join("\n") !== held.join("\n") || (renamed && held.length)) {
    const names = branch("NAME.LIST", [base.name, ...aliases].map((text) => leaf("NAME", text)), { TYPE: "String" });
    nodes.push(branch("LANGUAGENAME.LIST", [names, leaf("LANGUAGEID", "1033")]), ...childrenOf(existing ?? undefined, "LANGUAGENAME.LIST").slice(1));
  }

  /** The entries of a dated section with the new value in force: in place when there was none, from today when it changes one. */
  const dated = async (section: string, dateTag: string, hadValue: boolean, fill: (entry: XmlNode) => void): Promise<XmlNode[]> => {
    const all = entries(existing ?? undefined, section);
    const target = currentEntry(existing ?? undefined, section, dateTag);
    if (!target) {
      const entry = branch(section, [leaf(dateTag, await booksFrom())]);
      fill(entry);
      return [entry];
    }
    const entry: XmlNode = { ...target, children: [...target.children] };
    const later = hadValue && (childText(target, dateTag) ?? "") < today();
    if (later) setChild(entry, leaf(dateTag, today()));
    fill(entry);
    return later ? [...all, entry] : all.map((item) => (item === target ? entry : item));
  };

  const hsn = validHsn(wanted.hsn_code);
  if (meaningful(wanted.hsn_code) && !hsn) notSent.push("hsn_code");
  if (hsn && hsn !== now?.hsn_code) {
    add("hsn_code", hsn, ...await dated(HSN, "APPLICABLEFROM", Boolean(now?.hsn_code), (entry) => {
      setChild(entry, leaf("HSNCODE", hsn));
      setChild(entry, leaf("SRCOFHSNDETAILS", OWN_DETAILS));
    }));
  }

  const rate = wanted.gst_rate ?? null;
  if (rate !== null && (rate <= 0 || rate > 100)) notSent.push("gst_rate");
  else if (rate !== null && !same(now?.gst_rate ?? null, rate)) {
    const part = (head: string, value: number) =>
      branch("RATEDETAILS.LIST", [leaf("GSTRATEDUTYHEAD", head), leaf("GSTRATEVALUATIONTYPE", "Based on Value"), leaf("GSTRATE", String(value))]);
    // TallyPrime shows a rate only on an item for which GST applies and that is taxable.
    nodes.push(leaf("GSTAPPLICABLE", "Applicable"));
    add("gst_rate", rate, ...await dated(GST, "APPLICABLEFROM", (now?.gst_rate ?? null) !== null, (entry) => {
      setChild(entry, leaf("TAXABILITY", "Taxable"));
      setChild(entry, leaf("SRCOFGSTDETAILS", OWN_DETAILS));
      setChild(entry, branch("STATEWISEDETAILS.LIST", [
        leaf("STATENAME", "Any"), part("CGST", rate / 2), part("SGST/UTGST", rate / 2), part("IGST", rate),
      ]));
    }));
  }

  const supply = meaningful(wanted.supply_type);
  if (supply && !(now?.supply_type && sameName(now.supply_type, supply))) add("supply_type", supply, leaf("GSTTYPEOFSUPPLY", supply));

  for (const [field, section] of [["standard_price", PRICE], ["standard_cost", COST]] as const) {
    const value = wanted[field] ?? null;
    if (value === null || same(now?.[field] ?? null, value)) continue;
    if (value <= 0 || !unit || unitClash) { notSent.push(field); continue; }
    add(field, value, ...await dated(section, "DATE", (now?.[field] ?? null) !== null, (entry) => setChild(entry, leaf("RATE", `${value.toFixed(2)}/${unit}`))));
  }

  return { input: { ...base, parentGroup, unit: unitClash ? null : unit, details: nodes }, expected, notSent };
}

/** Fields that were sent but that TallyPrime does not show afterwards. */
export function stockItemNotKept(expected: StockItemPlan["expected"], item: XmlNode): string[] {
  const now = readStockItem(item);
  return Object.entries(expected).filter(([field, value]) => {
    if (field === "sku" || field === "barcode") return !now.aliases.some((alias) => sameName(alias, String(value)));
    const held = now[field as keyof StockItemDetails] as string | number | null;
    return typeof value === "number" ? !same(held as number | null, value) : !(held && sameName(String(held), value));
  }).map(([field]) => field);
}
