// Retrieves TallyPrime masters and turns them into the backend's record shape:
//   { master_type, name, parent_group, tally_guid, tally_alter_id, metadata }
//
// The backend accepts master_type LEDGER, STOCK_ITEM, TAX_LEDGER, UNIT and
// GODOWN. Groups are retrieved too, but only to work out each ledger's
// primary group (and therefore which ledgers are tax ledgers); they are not
// sent as records because the backend has no GROUP type.
import type { MasterRecord, MasterType } from "../apiClient.ts";
import { AgentError, toAgentError } from "../errors.ts";
import type { TallyClient, TallyObject } from "./client.ts";
import { BALANCE_COLLECTIONS, MASTER_COLLECTIONS, TAX_PRIMARY_GROUP } from "./schema.ts";
import { childText } from "./xml.ts";

export interface MasterSnapshot {
  records: MasterRecord[];
  counts: Record<string, number>;
  warnings: string[];
  /**
   * True only when every master type was retrieved and passed validation.
   * The backend deletes cached masters that are missing from a complete
   * snapshot, so this must never be true for a partial or doubtful result.
   */
  complete: boolean;
}

interface RawMaster { name: string; parent: string | null; guid: string | null; alterId: string | null }

const MAX_NAME = 300;
const clean = (value: string | null, max: number): string | null => {
  const trimmed = (value ?? "").trim();
  return trimmed && trimmed.length <= max ? trimmed : null;
};

/** "Primary" (or nothing) means the object sits at the top level. */
function normalizeParent(value: string | null): string | null {
  const parent = clean(value, MAX_NAME);
  return parent && parent.toLowerCase() !== "primary" ? parent : null;
}

export function readMasters(objects: TallyObject[], expectedElement: string, warnings: string[], label: string): RawMaster[] {
  const out: RawMaster[] = [];
  let unnamed = 0;
  let unexpected = 0;
  for (const object of objects) {
    if (object.element !== expectedElement) unexpected += 1;
    const name = clean(object.name, MAX_NAME);
    if (!name) { unnamed += 1; continue; }
    out.push({
      name,
      parent: normalizeParent(childText(object.node, "PARENT")),
      guid: clean(childText(object.node, "GUID"), 200),
      alterId: clean(childText(object.node, "ALTERID"), 100),
    });
  }
  if (unnamed) warnings.push(`${unnamed} ${label} without a usable name were skipped`);
  if (unexpected) warnings.push(`${unexpected} ${label} came back under an unexpected element name`);
  return out;
}

/** Walks up the group tree. Returns the top-level group and whether the path passes through `Duties & Taxes` or `Sundry Debtors`. */
export function resolveGroup(parent: string | null, groupParents: Map<string, string | null>): { primary: string | null; isTax: boolean; isCustomer: boolean } {
  const tax = TAX_PRIMARY_GROUP.toLowerCase();
  let current = parent;
  let primary = parent;
  let isTax = false;
  let isCustomer = false;
  const seen = new Set<string>();
  while (current) {
    const key = current.toLowerCase();
    if (seen.has(key)) break; // defensive: never loop on bad data
    seen.add(key);
    primary = current;
    if (key === tax) isTax = true;
    if (key === "sundry debtors") isCustomer = true;
    current = groupParents.get(key) ?? null;
  }
  return { primary, isTax, isCustomer };
}

function toRecord(type: MasterType, raw: RawMaster, metadata: Record<string, unknown> = {}): MasterRecord {
  return { master_type: type, name: raw.name, parent_group: raw.parent, tally_guid: raw.guid, tally_alter_id: raw.alterId, metadata };
}

export interface RawSnapshot {
  groups: RawMaster[];
  ledgers: RawMaster[];
  stockItems: RawMaster[];
  units: RawMaster[];
  godowns: RawMaster[];
}

/** Pure transformation from raw masters to backend records (de-duplicated per type and name). */
export function transformMasters(raw: RawSnapshot, warnings: string[] = []): MasterRecord[] {
  const groupParents = new Map<string, string | null>();
  for (const group of raw.groups) groupParents.set(group.name.toLowerCase(), group.parent);

  const records: MasterRecord[] = [];
  const seen = new Set<string>();
  let duplicates = 0;
  const add = (record: MasterRecord) => {
    const key = `${record.master_type}\u0000${record.name}`;
    if (seen.has(key)) { duplicates += 1; return; }
    seen.add(key);
    records.push(record);
  };

  for (const ledger of raw.ledgers) {
    const { primary, isTax, isCustomer } = resolveGroup(ledger.parent, groupParents);
    add(toRecord(isTax ? "TAX_LEDGER" : "LEDGER", ledger, { ...(primary ? { primary_group: primary } : {}), ...(isCustomer ? { customer_group: true } : {}) }));
  }
  for (const item of raw.stockItems) add(toRecord("STOCK_ITEM", item));
  for (const unit of raw.units) add(toRecord("UNIT", unit));
  for (const godown of raw.godowns) add(toRecord("GODOWN", godown));
  if (duplicates) warnings.push(`${duplicates} duplicate master names were ignored`);
  return records;
}

/**
 * A ledger's closing balance as "debit is positive" (what a customer owes).
 * Tally writes a debit balance as a negative amount; a "Dr"/"Cr" suffix, if a
 * release adds one, decides instead. Null when the text is not a number.
 */
export function parseLedgerBalance(text: string | null): number | null {
  if (text === null) return null;
  const trimmed = text.trim();
  if (trimmed === "") return 0;
  const match = /^(-?)\s*([0-9][0-9,]*(?:\.[0-9]+)?)\s*(dr|cr)?\.?$/i.exec(trimmed);
  if (!match) return null;
  const value = Number(match[2].replace(/,/g, ""));
  if (!Number.isFinite(value)) return null;
  const suffix = match[3]?.toLowerCase();
  const debit = suffix ? suffix === "dr" : match[1] === "-";
  return value === 0 ? 0 : debit ? value : -value;
}

/** The leading number of a quantity such as " 10 Nos" or "-2.5 kg". */
export function parseQuantity(text: string | null): number | null {
  if (text === null) return null;
  const trimmed = text.trim();
  if (trimmed === "") return 0;
  const match = /^(-?[0-9][0-9,]*(?:\.[0-9]+)?)(?:\s|$)/.exec(trimmed);
  if (!match) return null;
  const value = Number(match[1].replace(/,/g, ""));
  return Number.isFinite(value) ? value : null;
}

export interface Balances {
  /** Lower-cased ledger name -> balance, debit positive. */
  ledgers: Map<string, number>;
  /** Lower-cased stock item name -> closing quantity. */
  stock: Map<string, number>;
  warnings: string[];
}

/**
 * Reads closing balances. Never fails the pull because TallyPrime rejected a
 * balance request: the masters are still useful without them. Losing the
 * connection does fail it.
 */
export async function fetchBalances(client: TallyClient, companyName: string): Promise<Balances> {
  const warnings: string[] = [];
  const read = async (key: "ledgers" | "stockItems", label: string, parse: (text: string | null) => number | null) => {
    const out = new Map<string, number>();
    const spec = BALANCE_COLLECTIONS[key];
    try {
      let unreadable = 0;
      for (const object of await client.exportCollection(spec, companyName)) {
        if (!object.name) continue;
        const node = object.node.children.find((childNode) => childNode.name === "CLOSINGBALANCE");
        if (!node) continue;
        const value = parse(node.text);
        if (value === null) { unreadable += 1; continue; }
        out.set(object.name.trim().toLowerCase(), value);
      }
      if (unreadable) warnings.push(`${unreadable} ${label} balances could not be read`);
    } catch (raw) {
      const error = toAgentError(raw);
      if (error.code === "tally_unreachable" || error.code === "tally_timeout" || error.code === "tally_http_error") throw error;
      warnings.push(`${label} balances could not be retrieved: ${error.message}`);
    }
    return out;
  };
  const ledgers = await read("ledgers", "ledger", parseLedgerBalance);
  const stock = await read("stockItems", "stock item", parseQuantity);
  return { ledgers, stock, warnings };
}

/**
 * Pulls all supported masters for one company.
 * Groups and ledgers are required: if either cannot be read the whole pull
 * fails. Stock items, units and godowns are optional: if Tally rejects one of
 * them the others are still returned, with a warning and complete = false.
 */
export async function fetchMasters(client: TallyClient, companyName: string): Promise<MasterSnapshot> {
  const warnings: string[] = [];
  let complete = true;

  const required = async (key: "groups" | "ledgers", label: string) => {
    const spec = MASTER_COLLECTIONS[key];
    return readMasters(await client.exportCollection(spec, companyName), spec.element, warnings, label);
  };
  const optional = async (key: "stockItems" | "units" | "godowns", label: string) => {
    const spec = MASTER_COLLECTIONS[key];
    try {
      return readMasters(await client.exportCollection(spec, companyName), spec.element, warnings, label);
    } catch (raw) {
      const error = toAgentError(raw);
      // Losing the connection is not a property of this master type: fail the pull.
      if (error.code === "tally_unreachable" || error.code === "tally_timeout" || error.code === "tally_http_error") throw error;
      warnings.push(`${label} could not be retrieved: ${error.message}`);
      complete = false;
      return [] as RawMaster[];
    }
  };

  const groups = await required("groups", "groups");
  const ledgers = await required("ledgers", "ledgers");
  // Every Tally company has predefined groups and at least its default ledgers.
  if (groups.length === 0 || ledgers.length === 0) {
    throw new AgentError("tally_incomplete_data", "TallyPrime returned no groups or no ledgers for the company", { retryable: true });
  }
  const stockItems = await optional("stockItems", "stock items");
  const units = await optional("units", "units");
  const godowns = await optional("godowns", "godowns");

  const records = transformMasters({ groups, ledgers, stockItems, units, godowns }, warnings);
  if (warnings.length) complete = false;
  if (!ledgers.some((ledger) => ledger.guid)) {
    warnings.push("TallyPrime returned no identifiers (GUID) for ledgers");
    complete = false;
  }

  return {
    records,
    counts: {
      groups: groups.length, ledgers: ledgers.length, stock_items: stockItems.length,
      units: units.length, godowns: godowns.length, records: records.length,
      tax_ledgers: records.filter((record) => record.master_type === "TAX_LEDGER").length,
    },
    warnings,
    complete,
  };
}
