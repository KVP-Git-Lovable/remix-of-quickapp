// The details of a party ledger: address, state, PIN code, country, contact,
// GST and PAN. schema.ts, section H, describes where TallyPrime keeps them and
// what was seen on a real one.
//
// Two observations shape this module:
//   * The ledger screen shows the dated sections LEDMAILINGDETAILS.LIST and
//     LEDGSTREGDETAILS.LIST. The older direct elements (ADDRESS.LIST,
//     PARTYGSTIN, ...) are accepted on import, counted as stored, and not shown.
//   * A section that is sent REPLACES the stored one: a field left out of it is
//     erased. So a ledger is always read first, and what QuickApp does not name
//     is sent back as it was.
import { AgentError } from "../errors.ts";
import type { TallyClient } from "./client.ts";
import type { LedgerInput } from "./import.ts";
import { COMPANY_DATES_COLLECTION, LEDGER_DETAILS_COLLECTION, oneLedgerCollection } from "./schema.ts";
import { child, childrenOf, childText, findDeep, type XmlNode } from "./xml.ts";

/** Field names shared with QuickApp: job payloads and the metadata of pulled ledgers use the same ones. */
export interface LedgerDetails {
  address: string | null;
  phone: string | null;
  state: string | null;
  pincode: string | null;
  country: string | null;
  contact_name: string | null;
  email: string | null;
  gstin: string | null;
  gst_registration_type: string | null;
  pan: string | null;
}

const MAILING = "LEDMAILINGDETAILS.LIST";
const GST = "LEDGSTREGDETAILS.LIST";

/** State and union territory names as TallyPrime lists them, by the two digits a GSTIN starts with. */
const STATES: Readonly<Record<string, string>> = {
  "01": "Jammu & Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand",
  "06": "Haryana", "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim",
  "12": "Arunachal Pradesh", "13": "Nagaland", "14": "Manipur", "15": "Mizoram", "16": "Tripura", "17": "Meghalaya",
  "18": "Assam", "19": "West Bengal", "20": "Jharkhand", "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh",
  "24": "Gujarat", "26": "Dadra & Nagar Haveli and Daman & Diu", "27": "Maharashtra", "29": "Karnataka", "30": "Goa",
  "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry", "35": "Andaman & Nicobar Islands",
  "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh",
};
const STATE_ALIASES: Readonly<Record<string, string>> = {
  orissa: "Odisha", pondicherry: "Puducherry", uttaranchal: "Uttarakhand", "new delhi": "Delhi",
};

const squash = (value: string) => value.toLowerCase().normalize("NFC").replace(/&/g, " and ").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();

/** TallyPrime's spelling of an Indian state, or null when the text does not name one. */
export function tallyState(value: string | null | undefined): string | null {
  const wanted = squash(value ?? "");
  if (!wanted) return null;
  return Object.values(STATES).find((state) => squash(state) === wanted) ?? STATE_ALIASES[wanted] ?? null;
}

/** A GSTIN in the standard 15-character form, or null. It is never corrected beyond spaces and letter case. */
export function validGstin(value: string | null | undefined): string | null {
  const gstin = (value ?? "").replace(/\s+/g, "").toUpperCase();
  return /^\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/.test(gstin) && STATES[gstin.slice(0, 2)] ? gstin : null;
}

const validPincode = (value: string | null | undefined): string | null => {
  const pincode = (value ?? "").replace(/\s+/g, "");
  return /^[1-9]\d{5}$/.test(pincode) ? pincode : null;
};

/** PIN code and state from the end of an address ("..., Karnataka 575006"). Nothing is guessed from elsewhere in it. */
export function fromAddress(address: string | null | undefined): { state: string | null; pincode: string | null } {
  let rest = (address ?? "").trim().replace(/[\s,.]*\bindia\b[\s,.]*$/i, "");
  const tail = /(?:^|[\s,.-])([1-9]\d{2}\s?\d{3})[\s,.]*$/.exec(rest);
  const pincode = tail ? validPincode(tail[1]) : null;
  if (tail && pincode) rest = rest.slice(0, tail.index);
  rest = rest.replace(/[\s,.-]+(?:india)?[\s,.-]*$/i, "");
  const state = tallyState(rest.split(/[,\n]/).pop());
  return { state, pincode };
}

const LINE_LENGTH = 60;
/** Splits an address into lines at its own commas and line breaks. Nothing is cut off. */
export function addressLines(address: string | null | undefined): string[] {
  const lines: string[] = [];
  for (const paragraph of (address ?? "").split(/\r?\n/)) {
    let line = "";
    for (const part of paragraph.split(",").map((item) => item.replace(/\s+/g, " ").trim()).filter(Boolean)) {
      if (line && line.length + 2 + part.length > LINE_LENGTH) { lines.push(line); line = part; }
      else line = line ? `${line}, ${part}` : part;
    }
    if (line) lines.push(line);
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------
/** Tally writes "Not Applicable" (after a control character) for a field that was never filled. */
export const meaningful = (value: string | null | undefined): string | null => {
  const text = (value ?? "").trim();
  return text && !/^not applicable$/i.test(text) ? text : null;
};
const value = (node: XmlNode | undefined, name: string) => meaningful(childText(node, name));

export const today = () => {
  const now = new Date();
  return `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
};

/** The entries of a dated section. TallyPrime writes an empty element for a section without entries. */
export const entries = (ledger: XmlNode | undefined, section: string) => childrenOf(ledger, section).filter((entry) => entry.children.length > 0);

/** The entry in force today: the latest one that has started, else the earliest. */
export function currentEntry(ledger: XmlNode | undefined, section: string, dateTag = "APPLICABLEFROM"): XmlNode | undefined {
  const from = (entry: XmlNode) => childText(entry, dateTag) ?? "";
  const sorted = entries(ledger, section).sort((a, b) => from(a).localeCompare(from(b)));
  const started = sorted.filter((entry) => from(entry) <= today());
  return started[started.length - 1] ?? sorted[0];
}

const addressOf = (node: XmlNode | undefined): string | null =>
  meaningful(childrenOf(child(node, "ADDRESS.LIST"), "ADDRESS").map((line) => line.text.replace(/^[\s,]+|[\s,]+$/g, "")).filter(Boolean).join(", "));

export function readLedgerDetails(ledger: XmlNode): LedgerDetails {
  const mailing = currentEntry(ledger, MAILING);
  const gst = currentEntry(ledger, GST);
  return {
    address: addressOf(mailing) ?? addressOf(ledger),
    phone: value(ledger, "LEDGERPHONE") ?? value(ledger, "LEDGERMOBILE") ?? meaningful(findDeep(child(ledger, "CONTACTDETAILS.LIST"), "PHONENUMBER")?.text),
    state: value(mailing, "STATE") ?? value(ledger, "LEDSTATENAME"),
    pincode: value(mailing, "PINCODE") ?? value(ledger, "PINCODE"),
    country: value(mailing, "COUNTRY") ?? value(ledger, "COUNTRYOFRESIDENCE"),
    contact_name: value(ledger, "LEDGERCONTACT"),
    email: value(ledger, "EMAIL"),
    gstin: value(gst, "GSTIN") ?? value(ledger, "PARTYGSTIN"),
    gst_registration_type: value(gst, "GSTREGISTRATIONTYPE") ?? value(ledger, "GSTREGISTRATIONTYPE"),
    pan: value(ledger, "INCOMETAXNUMBER"),
  };
}

export const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** One ledger with its details, or null when TallyPrime has no ledger of that name. */
export async function fetchLedger(client: TallyClient, company: string, name: string): Promise<XmlNode | null> {
  const found = await client.exportCollection(oneLedgerCollection(name), company);
  return found.find((object) => object.name && sameName(object.name, name))?.node ?? null;
}

/** Details of every ledger, by lower-cased name. */
export async function fetchLedgerDetails(client: TallyClient, company: string): Promise<Map<string, LedgerDetails>> {
  const out = new Map<string, LedgerDetails>();
  for (const object of await client.exportCollection(LEDGER_DETAILS_COLLECTION, company)) {
    if (object.name) out.set(object.name.trim().toLowerCase(), readLedgerDetails(object.node));
  }
  return out;
}

/** The day the company's books begin (YYYYMMDD): the first day a dated section can apply from. */
export async function fetchBooksFrom(client: TallyClient, company: string): Promise<string> {
  const found = (await client.exportCollection(COMPANY_DATES_COLLECTION)).find((object) => object.name && sameName(object.name, company));
  const date = childText(found?.node, "BOOKSFROM") ?? childText(found?.node, "STARTINGFROM");
  if (!date || !/^\d{8}$/.test(date)) throw new AgentError("tally_unexpected_response", "TallyPrime did not say when the company's books begin", { retryable: true });
  return date;
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------
export const leaf = (name: string, text: string): XmlNode => ({ name, attrs: {}, children: [], text });

export function setChild(entry: XmlNode, node: XmlNode): void {
  const index = entry.children.findIndex((item) => item.name === node.name);
  if (index === -1) entry.children.push(node); else entry.children[index] = node;
}

export interface LedgerPlan {
  input: LedgerInput;
  /** What the ledger must show afterwards, for the fields this plan sets. */
  expected: Partial<LedgerDetails>;
  /** Fields QuickApp named that are not in a form TallyPrime can take. */
  notSent: string[];
}

/**
 * Works out what to send for one ledger.
 *   wanted     what QuickApp says (a blank is "no statement", never "erase")
 *   existing   the ledger as TallyPrime has it, or null when it is new
 *   booksFrom  called only when a section has to be started
 * A state or PIN code read from the address fills a blank, or goes with an address that is new to Tally.
 */
export async function planLedger(
  base: Pick<LedgerInput, "name" | "currentName" | "parentGroup" | "action">, wanted: Partial<LedgerDetails>,
  existing: XmlNode | null, booksFrom: () => Promise<string>,
): Promise<LedgerPlan> {
  const current: Partial<LedgerDetails> = existing ? readLedgerDetails(existing) : {};
  const notSent: string[] = [];
  const checked = (key: "state" | "pincode" | "gstin", check: (text: string) => string | null): string | null => {
    const given = meaningful(wanted[key]);
    const usable = given ? check(given) : null;
    if (given && !usable) notSent.push(key);
    return usable;
  };
  const gstin = checked("gstin", validGstin);
  const derived = fromAddress(wanted.address);
  const lines = addressLines(wanted.address);
  // An address brings its own state and PIN code along: when it is a new one, the stored ones belong to the old address.
  const moved = lines.length > 0 && squash(lines.join(", ")) !== squash(current.address ?? "");
  const state = checked("state", tallyState) ?? (moved ? derived.state : null) ??
    (current.state ? null : derived.state ?? (gstin ? STATES[gstin.slice(0, 2)] : null));
  const pincode = checked("pincode", validPincode) ?? (moved || !current.pincode ? derived.pincode : null);
  const indian = (lines.length > 0 || pincode || state) && (state ?? tallyState(current.state));
  const country = meaningful(wanted.country) ?? (indian && !current.country ? "India" : null);

  const expected: Partial<LedgerDetails> = {};
  const note = (key: keyof LedgerDetails, text: string | null | undefined) => { if (text) expected[key] = text; };
  const sections: XmlNode[] = [];
  /** Adds a section: its other entries as they are, and the one in force with `fill` applied. */
  const section = async (name: string, fill: (entry: XmlNode, started: boolean) => void) => {
    const all = entries(existing ?? undefined, name);
    const target = currentEntry(existing ?? undefined, name);
    const entry: XmlNode = target ? { ...target, children: [...target.children] } : { name, attrs: {}, children: [leaf("APPLICABLEFROM", await booksFrom())], text: "" };
    fill(entry, !target);
    sections.push(...(target ? all.map((item) => (item === target ? entry : item)) : [entry]));
  };

  // The name printed on documents follows a rename, unless it was set to something else by hand.
  const printedName = value(currentEntry(existing ?? undefined, MAILING), "MAILINGNAME");
  const reprint = Boolean(base.currentName && printedName && sameName(printedName, base.currentName));
  if (lines.length || pincode || state || country || reprint) {
    await section(MAILING, (entry, started) => {
      // A new section takes over what the older direct elements held, so that nothing disappears.
      const keep = (own: string | null | undefined, old: string | null | undefined) => own ?? (started ? old ?? null : null);
      const useLines = lines.length ? lines : started ? addressLines(current.address) : [];
      if (useLines.length) setChild(entry, { name: "ADDRESS.LIST", attrs: { TYPE: "String" }, children: useLines.map((line) => leaf("ADDRESS", line)), text: "" });
      const put = (name: string, text: string | null) => { if (text) setChild(entry, leaf(name, text)); };
      put("PINCODE", keep(pincode, current.pincode));
      if (reprint || !value(entry, "MAILINGNAME")) put("MAILINGNAME", base.name);
      put("STATE", keep(state, current.state));
      put("COUNTRY", keep(country, current.country));
    });
    note("address", lines.join(", "));
    note("pincode", pincode);
    note("state", state);
    note("country", country);
  }
  if (gstin) {
    const type = meaningful(wanted.gst_registration_type) ?? current.gst_registration_type ?? "Regular";
    await section(GST, (entry) => { setChild(entry, leaf("GSTREGISTRATIONTYPE", type)); setChild(entry, leaf("GSTIN", gstin)); });
    note("gstin", gstin);
    note("gst_registration_type", type);
  }

  const direct = { phone: meaningful(wanted.phone), contact: meaningful(wanted.contact_name), email: meaningful(wanted.email), pan: meaningful(wanted.pan) };
  note("phone", direct.phone);
  note("contact_name", direct.contact);
  note("email", direct.email);
  note("pan", direct.pan);
  return { input: { ...base, ...direct, sections }, expected, notSent };
}

/** Details that were sent but that TallyPrime does not show afterwards. */
export function detailsNotKept(expected: Partial<LedgerDetails>, ledger: XmlNode): string[] {
  const now = readLedgerDetails(ledger);
  return (Object.keys(expected) as Array<keyof LedgerDetails>).filter((key) => squash(now[key] ?? "") !== squash(expected[key] ?? ""));
}
