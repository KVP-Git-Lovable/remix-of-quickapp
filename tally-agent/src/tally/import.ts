// Writing to TallyPrime: "Import Data" requests for masters and vouchers.
//
// The request and response shapes used here are described, with their
// verification status, in section E of schema.ts. In short: the envelope and
// the response counters are Tally's documented format, the response was seen
// in what a TallyPrime sent back to an earlier connector. On one real
// TallyPrime (Educational mode) the ledger, unit, Sales-without-items and
// Receipt imports have been stored; the stock-item and item-invoice imports
// have not been tried there (sections F and G list what was seen).
//
// A request is reported as successful only when TallyPrime's own counters say
// so (see readImportResponse). HTTP 200 alone means nothing.
import { AgentError } from "../errors.ts";
import { escapeXml, parseXml, serializeXml, type XmlNode } from "./xml.ts";

// ---------------------------------------------------------------------------
// Response
// ---------------------------------------------------------------------------
export interface ImportResult {
  ok: boolean;
  created: number;
  altered: number;
  deleted: number;
  combined: number;
  ignored: number;
  errors: number;
  exceptions: number;
  cancelled: number;
  /** TallyPrime's id of the last voucher it stored ("0" when none). */
  lastVchId: string | null;
  /** TallyPrime's own error lines, in order. */
  lineErrors: string[];
  rawXml: string;
}

function collect(node: XmlNode, name: string, out: XmlNode[] = []): XmlNode[] {
  if (node.name === name) out.push(node);
  for (const childNode of node.children) collect(childNode, name, out);
  return out;
}

const COUNTERS = ["CREATED", "ALTERED", "DELETED", "COMBINED", "IGNORED", "ERRORS", "EXCEPTIONS", "CANCELLED"] as const;

/**
 * Reads the answer to an import request.
 * Throws AgentError("tally_unexpected_response") when the document carries no
 * import counters at all: then nothing is known about what TallyPrime did.
 */
export function readImportResponse(body: string): ImportResult {
  if (!body.trim()) throw new AgentError("tally_empty_response", "TallyPrime returned an empty response", { retryable: true });
  const root = parseXml(body);
  const counts: Record<string, number> = {};
  let seen = 0;
  for (const name of COUNTERS) {
    const node = collect(root, name)[0];
    const value = node ? Number(node.text.trim()) : NaN;
    if (node && Number.isInteger(value) && value >= 0) { counts[name] = value; seen += 1; }
    else counts[name] = 0;
  }
  const lineErrors = collect(root, "LINEERROR").map((node) => node.text.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (seen === 0 && lineErrors.length === 0) {
    const text = root.children.length === 0 ? root.text.replace(/\s+/g, " ").trim().slice(0, 300) : "";
    throw new AgentError("tally_unexpected_response",
      text ? `TallyPrime did not process the request: ${text}` : "TallyPrime's answer contains no import result", { retryable: false });
  }
  const lastVchId = collect(root, "LASTVCHID")[0]?.text.trim() || null;
  const stored = counts.CREATED + counts.ALTERED + counts.COMBINED + counts.IGNORED;
  return {
    ok: lineErrors.length === 0 && counts.ERRORS === 0 && counts.EXCEPTIONS === 0 && stored > 0,
    created: counts.CREATED, altered: counts.ALTERED, deleted: counts.DELETED, combined: counts.COMBINED,
    ignored: counts.IGNORED, errors: counts.ERRORS, exceptions: counts.EXCEPTIONS, cancelled: counts.CANCELLED,
    lastVchId, lineErrors, rawXml: body.slice(0, 4000),
  };
}

/** One sentence that says why an import was not stored. */
export function importFailureMessage(result: ImportResult): string {
  if (result.lineErrors.length) return result.lineErrors.join(" ").slice(0, 1000);
  if (result.errors || result.exceptions) return `TallyPrime reported ${result.errors} error(s) and ${result.exceptions} exception(s) without a reason`;
  return "TallyPrime accepted the request but stored nothing";
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------
const el = (name: string, value: string | null | undefined) =>
  value === null || value === undefined || value === "" ? "" : `<${name}>${escapeXml(value)}</${name}>`;

/** Amounts always carry two decimals. */
export const money = (value: number) => (Math.round(value * 100) / 100).toFixed(2);
/** Quantities: up to four decimals, no trailing zeros. */
export const quantity = (value: number) => String(Math.round(value * 10000) / 10000);

/** "2026-04-01" from "2026-04-01" or from a timestamp (then: the date on this computer's clock). */
export function isoDay(value: string): string {
  const plain = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (plain) return plain[0];
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new AgentError("invalid_job_payload", "The job's date could not be read");
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}`;
}

/** YYYYMMDD, the form TallyPrime reads. */
export const tallyDate = (value: string): string => isoDay(value).replace(/-/g, "");

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "14-Jul-2026", the way TallyPrime shows a date. */
export function displayDate(value: string): string {
  const [year, month, day] = isoDay(value).split("-");
  return `${day}-${MONTHS[Number(month) - 1]}-${year}`;
}

/**
 * The dates to try, nearest first, for a voucher whose own date a TallyPrime in
 * Educational mode refused: that mode takes vouchers only on the 1st, 2nd and
 * last day of a month (schema.ts, section F). Empty for the 1st and 2nd, which
 * that mode accepts: a refusal of those has another cause.
 */
export function educationalDates(value: string): string[] {
  const [year, month, day] = isoDay(value).split("-").map(Number);
  if (day <= 2) return [];
  const last = new Date(year, month, 0).getDate();
  const iso = (target: number) => `${year}-${String(month).padStart(2, "0")}-${String(target).padStart(2, "0")}`;
  // The last day itself was refused: some releases take only the 31st as a last day.
  if (day === last) return [iso(2)];
  return day - 2 <= last - day ? [iso(2), iso(last)] : [iso(last), iso(2)];
}

/** TallyPrime's answer to a voucher dated on a day it does not take (seen for a 14th in Educational mode). */
export const dateRefused = (result: ImportResult): boolean =>
  result.lineErrors.some((line) => /voucher date is missing/i.test(line));

export function importEnvelope(report: "All Masters" | "Vouchers", company: string, messages: string): string {
  return (
    "<ENVELOPE>" +
      "<HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>" +
      "<BODY><IMPORTDATA>" +
        `<REQUESTDESC><REPORTNAME>${report}</REPORTNAME>` +
          `<STATICVARIABLES><SVCURRENTCOMPANY>${escapeXml(company)}</SVCURRENTCOMPANY></STATICVARIABLES>` +
        "</REQUESTDESC>" +
        `<REQUESTDATA><TALLYMESSAGE xmlns:UDF="TallyUDF">${messages}</TALLYMESSAGE></REQUESTDATA>` +
      "</IMPORTDATA></BODY>" +
    "</ENVELOPE>"
  );
}

export interface LedgerInput {
  name: string;
  /** The name TallyPrime has now, when this import renames the ledger. */
  currentName?: string | null;
  parentGroup: string;
  action: "Create" | "Alter";
  phone?: string | null;
  contact?: string | null;
  email?: string | null;
  pan?: string | null;
  /** Complete dated sections (address and GST details); ledgerDetails.ts prepares them. */
  sections?: XmlNode[];
}

export function ledgerXml(input: LedgerInput): string {
  return (
    `<LEDGER NAME="${escapeXml(input.currentName ?? input.name)}" ACTION="${input.action}">` +
      el("NAME", input.name) +
      el("PARENT", input.parentGroup) +
      el("LEDGERPHONE", input.phone) +
      el("LEDGERCONTACT", input.contact) +
      el("EMAIL", input.email) +
      el("INCOMETAXNUMBER", input.pan) +
      (input.sections ?? []).map(serializeXml).join("") +
    "</LEDGER>"
  );
}

/** A simple unit of measure ("kg", "Nos"), as QuickApp names it on a product, with its full name ("Kilogram") when known. */
export function unitXml(name: string, formalName: string | null = null): string {
  return `<UNIT NAME="${escapeXml(name)}" ACTION="Create">${el("NAME", name)}${el("ORIGINALNAME", formalName)}<ISSIMPLEUNIT>Yes</ISSIMPLEUNIT></UNIT>`;
}

export function stockGroupXml(name: string): string {
  return `<STOCKGROUP NAME="${escapeXml(name)}" ACTION="Create">${el("NAME", name)}</STOCKGROUP>`;
}

export interface StockItemInput {
  name: string;
  /** The name TallyPrime has now, when this import renames the item. */
  currentName?: string | null;
  /** Null: the item sits at the top level. */
  parentGroup: string | null;
  unit: string | null;
  action: "Create" | "Alter";
  /** Everything else, in complete sections; stockItem.ts prepares them. */
  details?: XmlNode[];
}

/**
 * TallyPrime writes its own words with a control character before them
 * ("&#4; Applicable"), which the reader drops and escapeXml cannot write.
 */
const OWN_WORDS = /<(GSTAPPLICABLE|STATENAME|TAXABILITY)>(Applicable|Not Applicable|Any|Unknown)<\//g;
const withOwnWords = (xml: string) => xml.replace(OWN_WORDS, "<$1>&#4; $2</");

export function stockItemXml(input: StockItemInput): string {
  return (
    `<STOCKITEM NAME="${escapeXml(input.currentName ?? input.name)}" ACTION="${input.action}">` +
      el("NAME", input.name) +
      el("PARENT", input.parentGroup) +
      el("BASEUNITS", input.unit) +
      withOwnWords((input.details ?? []).map(serializeXml).join("")) +
    "</STOCKITEM>"
  );
}

/** One accounting line. `debit` true: the ledger is debited. */
export interface LedgerLine { ledger: string; amount: number; debit: boolean; party?: boolean }

function ledgerLine(tag: string, line: LedgerLine): string {
  // Tally's convention: a debit is a negative amount with ISDEEMEDPOSITIVE Yes.
  return (
    `<${tag}>` +
      el("LEDGERNAME", line.ledger) +
      `<ISDEEMEDPOSITIVE>${line.debit ? "Yes" : "No"}</ISDEEMEDPOSITIVE>` +
      (line.party ? "<ISPARTYLEDGER>Yes</ISPARTYLEDGER>" : "") +
      `<AMOUNT>${line.debit ? "-" : ""}${money(line.amount)}</AMOUNT>` +
    `</${tag}>`
  );
}

export interface SalesItem { name: string; quantity: number; rate: number; amount: number; unit: string | null }

export interface SalesVoucherInput {
  remoteId: string;
  date: string;
  voucherNumber: string;
  narration: string | null;
  party: string;
  salesLedger: string;
  total: number;
  items: SalesItem[];
  /** Credits besides the sales ledger (taxes), and debits besides the party (discount). */
  otherLines: LedgerLine[];
  /** Credit to the sales ledger when there are no items. */
  salesAmount: number;
}

/** Debits minus credits, in paise. Zero for a voucher TallyPrime can accept. */
export function salesImbalance(input: SalesVoucherInput): number {
  const paise = (value: number) => Math.round(value * 100);
  let balance = paise(input.total);
  for (const item of input.items) balance -= paise(item.amount);
  if (input.items.length === 0) balance -= paise(input.salesAmount);
  for (const line of input.otherLines) balance += line.debit ? paise(line.amount) : -paise(line.amount);
  return balance;
}

export function salesVoucherXml(input: SalesVoucherInput): string {
  const invoice = input.items.length > 0;
  const view = invoice ? "Invoice Voucher View" : "Accounting Voucher View";
  const tag = invoice ? "LEDGERENTRIES.LIST" : "ALLLEDGERENTRIES.LIST";
  const items = input.items.map((item) => {
    const unit = item.unit ? ` ${item.unit}` : "";
    return (
      "<ALLINVENTORYENTRIES.LIST>" +
        el("STOCKITEMNAME", item.name) +
        "<ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>" +
        `<RATE>${escapeXml(`${money(item.rate)}${item.unit ? `/${item.unit}` : ""}`)}</RATE>` +
        `<AMOUNT>${money(item.amount)}</AMOUNT>` +
        `<ACTUALQTY>${escapeXml(` ${quantity(item.quantity)}${unit}`)}</ACTUALQTY>` +
        `<BILLEDQTY>${escapeXml(` ${quantity(item.quantity)}${unit}`)}</BILLEDQTY>` +
        ledgerLine("ACCOUNTINGALLOCATIONS.LIST", { ledger: input.salesLedger, amount: item.amount, debit: false }) +
      "</ALLINVENTORYENTRIES.LIST>"
    );
  }).join("");
  const date = tallyDate(input.date);
  return (
    `<VOUCHER REMOTEID="${escapeXml(input.remoteId)}" VCHTYPE="Sales" ACTION="Create" OBJVIEW="${view}">` +
      el("DATE", date) + el("EFFECTIVEDATE", date) +
      "<VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>" +
      el("VOUCHERNUMBER", input.voucherNumber) + el("REFERENCE", input.voucherNumber) +
      el("PARTYLEDGERNAME", input.party) +
      `<PERSISTEDVIEW>${view}</PERSISTEDVIEW>` +
      (invoice ? "<ISINVOICE>Yes</ISINVOICE>" : "") +
      el("NARRATION", input.narration) +
      ledgerLine(tag, { ledger: input.party, amount: input.total, debit: true, party: true }) +
      (invoice ? "" : ledgerLine(tag, { ledger: input.salesLedger, amount: input.salesAmount, debit: false })) +
      input.otherLines.map((line) => ledgerLine(tag, line)).join("") +
      items +
    "</VOUCHER>"
  );
}

export interface ReceiptVoucherInput {
  remoteId: string;
  date: string;
  voucherNumber: string;
  narration: string | null;
  party: string;
  cashOrBank: string;
  amount: number;
}

export function receiptVoucherXml(input: ReceiptVoucherInput): string {
  const date = tallyDate(input.date);
  const view = "Accounting Voucher View";
  return (
    `<VOUCHER REMOTEID="${escapeXml(input.remoteId)}" VCHTYPE="Receipt" ACTION="Create" OBJVIEW="${view}">` +
      el("DATE", date) + el("EFFECTIVEDATE", date) +
      "<VOUCHERTYPENAME>Receipt</VOUCHERTYPENAME>" +
      el("VOUCHERNUMBER", input.voucherNumber) +
      el("PARTYLEDGERNAME", input.party) +
      `<PERSISTEDVIEW>${view}</PERSISTEDVIEW>` +
      el("NARRATION", input.narration) +
      ledgerLine("ALLLEDGERENTRIES.LIST", { ledger: input.party, amount: input.amount, debit: false, party: true }) +
      ledgerLine("ALLLEDGERENTRIES.LIST", { ledger: input.cashOrBank, amount: input.amount, debit: true }) +
    "</VOUCHER>"
  );
}
