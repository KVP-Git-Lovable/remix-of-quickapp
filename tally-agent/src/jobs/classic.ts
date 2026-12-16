// Jobs of the classic QuickApp contract (see apiClient.ts).
//
//   TALLY_TO_APP  RUN_SYNC, PULL_MASTERS, PULL_OUTSTANDING
//                 read masters and closing balances, deliver up to 500 records
//   APP_TO_TALLY  LEDGER, STOCK_ITEM, SALES_VOUCHER, RECEIPT_VOUCHER
//                 write one master or voucher into TallyPrime
//
// Rules this module enforces:
//   * a job is reported as synced only when TallyPrime's own counters say the
//     record was stored, and only after QuickApp confirmed the acknowledgement;
//   * a job that could not even be sent (TallyPrime closed) is NOT reported as
//     failed: it is left alone and QuickApp hands it out again after its lease;
//   * a voucher whose answer was lost is reported as failed and never re-sent
//     by the agent, because it may already be in the books;
//   * nothing is written that the job does not name. The exceptions are
//     prerequisites the job itself names and TallyPrime reported missing: the
//     stock group and the unit of a stock item, the sales ledger of a sales
//     voucher, and its party ledger when the job carries the party's details;
//   * a ledger is read before it is written: TallyPrime erases what a section
//     does not repeat, so the details QuickApp does not name are sent back as
//     they were. It is read again afterwards, and details TallyPrime did not
//     keep are reported (fields_not_kept), never assumed stored;
//   * the sync scope (SyncScope) decides which records are sent at all. A
//     record outside it is reported as failed with a reason that starts with
//     OUT_OF_SCOPE, and nothing is sent to TallyPrime for it;
//   * a voucher whose date TallyPrime refuses (Educational mode) is sent on
//     the nearest date that mode takes, with its own date in the narration.
import type { AgentJob, BackendClient, ClassicAck, MasterRecord } from "../apiClient.ts";
import { AgentError, isAuthError, isLostRequest, toAgentError } from "../errors.ts";
import type { Logger } from "../logger.ts";
import type { TallyClient } from "../tally/client.ts";
import { assertSameCompany } from "../tally/company.ts";
import {
  dateRefused, displayDate, educationalDates, importEnvelope, importFailureMessage, isoDay, ledgerXml, readImportResponse,
  receiptVoucherXml, salesImbalance, salesVoucherXml, stockGroupXml, stockItemXml, unitXml, type ImportResult,
  type LedgerLine, type SalesItem, type SalesVoucherInput,
} from "../tally/import.ts";
import { detailsNotKept, fetchBooksFrom, fetchLedger, fetchLedgerDetails, planLedger, type LedgerDetails, type LedgerPlan } from "../tally/ledgerDetails.ts";
import { fetchBalances, fetchMasters, readMasters } from "../tally/masters.ts";
import { MASTER_COLLECTIONS } from "../tally/schema.ts";
import { childText } from "../tally/xml.ts";
import { splitIntoBatches, type JobOutcome } from "./pullMasters.ts";

export const CLASSIC_PULL_TYPES: readonly string[] = ["RUN_SYNC", "PULL_MASTERS", "PULL_OUTSTANDING"];
export const CLASSIC_PUSH_TYPES: readonly string[] = ["LEDGER", "STOCK_ITEM", "SALES_VOUCHER", "RECEIPT_VOUCHER"];
/**
 * Which records this connector synchronises.
 *   "core"  retailers (ledgers under Sundry Debtors), units (from a product's
 *           unit; the stock item itself is not sent), sales vouchers without
 *           item lines and without a discount, and receipts. From TallyPrime:
 *           ledgers with their balances, and units.
 *   "full"  everything the connector can do.
 */
export type SyncScope = "core" | "full";
export const SYNC_SCOPES: readonly SyncScope[] = ["core", "full"];
/** How the reason of a record that is not sent because of the scope begins. */
export const OUT_OF_SCOPE = "Outside this connector's sync scope: ";
const RETAILER_GROUP = "Sundry Debtors";
/** Tally's reserved group for income from sales; a sales ledger the job names is created under it. */
const SALES_GROUP = "Sales Accounts";
/** A rounding difference larger than this is a mistake in the voucher, not rounding. */
const MAX_ROUND_OFF = 1;
/** Reported for a voucher whose answer was lost. Such a voucher is never sent again automatically. */
export const VOUCHER_UNCERTAIN = "TallyPrime did not answer in time. The voucher may or may not have been saved: check in TallyPrime before retrying.";

export interface ClassicContext {
  /** Where outcomes are reported. Earlier records (backlog.ts) pass a recorder that tells QuickApp nothing. */
  backend: Pick<BackendClient, "ackClassic">;
  /** Keeps a report that got lost on the way, to be sent again before the next poll. */
  keepUnreported?: (job: AgentJob, ack: ClassicAck) => void;
  tally: TallyClient;
  logger: Logger;
  company: { guid: string; name: string };
  preferredCompanyName?: string | null;
  /** The agent's sync settings from QuickApp (rules that switch directions on and off). */
  syncConfig: unknown;
  scope: SyncScope;
  /** Where the next pull continues when a company has more than 500 masters. */
  cursor: { offset: number };
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const bad = (message: string) => new AgentError("invalid_job_payload", message);

function text(payload: Record<string, unknown>, key: string, max = 300): string | null {
  const value = payload[key];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}
function required(payload: Record<string, unknown>, key: string, max = 300): string {
  const value = text(payload, key, max);
  if (!value) throw bad(`The job has no ${key}`);
  return value;
}
function amount(payload: Record<string, unknown>, key: string): number | null {
  const value = payload[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** A sync rule is on unless QuickApp explicitly switched it off. */
function ruleEnabled(syncConfig: unknown, rule: string): boolean {
  const rules = isObject(syncConfig) && isObject(syncConfig.rules) ? syncConfig.rules : {};
  return rules[rule] !== false;
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** The name TallyPrime says is missing, for "Ledger 'X' does not exist!" style lines. */
function missingName(result: ImportResult, kind: string): string | null {
  for (const line of result.lineErrors) {
    const match = new RegExp(`^${kind} '(.+)' does not exist`, "i").exec(line);
    if (match) return match[1];
  }
  return null;
}

const NOT_CONFIRMED = "QuickApp did not confirm this yet; it will be told again.";

/** True when the report was lost on the way and is kept to be sent again. */
function keepLostReport(context: ClassicContext, job: AgentJob, ack: ClassicAck, error: AgentError): boolean {
  if (!context.keepUnreported || !isLostRequest(error)) return false;
  context.keepUnreported(job, ack);
  context.logger.warn("QuickApp did not confirm the result of a job; it will be sent again", { job_id: job.id, code: error.code });
  return true;
}

async function reportFailure(context: ClassicContext, job: AgentJob, message: string, response: Record<string, unknown> = {}): Promise<JobOutcome> {
  const ack: ClassicAck = {
    jobId: job.id, status: "failed", errorMessage: message,
    response: { ok: false, company_name: context.company.name, ...response },
  };
  try {
    await context.backend.ackClassic(ack);
    return { status: "failed", error: message, willRetry: false };
  } catch (raw) {
    const error = toAgentError(raw);
    if (isAuthError(error)) throw error;
    if (error.code === "job_not_claimed") return { status: "abandoned", reason: error.message };
    if (keepLostReport(context, job, ack, error)) return { status: "failed", error: message, willRetry: false };
    context.logger.warn("Could not report the failed job", { job_id: job.id, code: error.code, error: error.message });
    // Unreported: the lease expires and QuickApp hands the job out again.
    return { status: "failed", error: message, willRetry: true };
  }
}

async function reportSynced(
  context: ClassicContext, job: AgentJob,
  ack: { response: Record<string, unknown>; records?: MasterRecord[]; tallyGuid?: string | null; tallyAlterId?: string | null },
  outcome: Extract<JobOutcome, { status: "synced" }>,
): Promise<JobOutcome> {
  const report: ClassicAck = {
    jobId: job.id, status: "synced", response: { company_name: context.company.name, ...ack.response },
    records: ack.records ?? [], tallyGuid: ack.tallyGuid, tallyAlterId: ack.tallyAlterId,
  };
  try {
    await context.backend.ackClassic(report);
    return outcome;
  } catch (raw) {
    const error = toAgentError(raw);
    if (isAuthError(error)) throw error;
    if (error.code === "job_not_claimed") return { status: "abandoned", reason: error.message };
    if (keepLostReport(context, job, report, error)) {
      return { ...outcome, note: outcome.note ? `${outcome.note} ${NOT_CONFIRMED}` : NOT_CONFIRMED };
    }
    context.logger.warn("The job was done but QuickApp did not record it", { job_id: job.id, code: error.code, error: error.message });
    return { status: "failed", error: `Done in TallyPrime, but QuickApp did not record it: ${error.message}`, willRetry: true };
  }
}

/** Nothing is sent to TallyPrime for a record the scope leaves out; QuickApp is told why. */
const outOfScope = (context: ClassicContext, job: AgentJob, what: string): Promise<JobOutcome> =>
  reportFailure(context, job, `${OUT_OF_SCOPE}${what}`, { out_of_scope: true, scope: context.scope });

/** Left alone on purpose: QuickApp hands the job out again when its lease ends. */
const notSent = (reason: string): JobOutcome => ({ status: "failed", error: `${reason} QuickApp will send the job again.`, willRetry: true });

const UNREACHABLE = new Set(["tally_unreachable", "tally_company_unavailable"]);

// ---------------------------------------------------------------------------
// TALLY_TO_APP
// ---------------------------------------------------------------------------
/** Like the balances: masters are still useful without the details, but losing the connection fails the pull. */
async function readDetails(context: ClassicContext): Promise<{ ledgers: Map<string, LedgerDetails>; warnings: string[] }> {
  try {
    return { ledgers: await fetchLedgerDetails(context.tally, context.company.name), warnings: [] };
  } catch (raw) {
    const error = toAgentError(raw, "tally_error");
    if (UNREACHABLE.has(error.code) || error.code === "tally_timeout" || error.code === "tally_http_error") throw error;
    return { ledgers: new Map(), warnings: [`ledger details could not be retrieved: ${error.message}`] };
  }
}

async function runPull(job: AgentJob, context: ClassicContext): Promise<JobOutcome> {
  const { tally, company, logger } = context;
  let records: MasterRecord[];
  let warnings: string[];
  let counts: Record<string, number>;
  try {
    const snapshot = await fetchMasters(tally, company.name);
    if (snapshot.records.length === 0) throw new AgentError("tally_incomplete_data", "TallyPrime returned no masters", { retryable: true });
    const balances = await fetchBalances(tally, company.name);
    const details = await readDetails(context);
    await assertSameCompany(tally, company.guid, context.preferredCompanyName);
    warnings = [...snapshot.warnings, ...balances.warnings, ...details.warnings];
    counts = snapshot.counts;
    records = snapshot.records.map((found) => {
      const key = found.name.trim().toLowerCase();
      // Every detail is named, with null for a blank: QuickApp can tell "blank in TallyPrime" from "not reported".
      const record = found.master_type === "LEDGER" && details.ledgers.has(key)
        ? { ...found, metadata: { ...found.metadata, ...details.ledgers.get(key)! } } : found;
      if (record.master_type === "LEDGER" && balances.ledgers.has(key)) {
        const balance = balances.ledgers.get(key)!;
        // What the party owes. A credit balance (an advance) is not an outstanding amount.
        return { ...record, metadata: { ...record.metadata, closing_balance: balance, outstanding_amount: Math.max(balance, 0) } };
      }
      if (record.master_type === "STOCK_ITEM" && balances.stock.has(key)) {
        return { ...record, metadata: { ...record.metadata, closing_stock: balances.stock.get(key)! } };
      }
      return record;
    });
    // Stock and godowns are outside the core scope: QuickApp's stock is not touched.
    if (context.scope === "core") records = records.filter((record) => record.master_type !== "STOCK_ITEM" && record.master_type !== "GODOWN");
  } catch (raw) {
    const error = toAgentError(raw, "tally_error");
    logger.warn("The pull could not read from TallyPrime", { job_id: job.id, code: error.code, error: error.message });
    if (UNREACHABLE.has(error.code) || error.code === "tally_timeout") return notSent("TallyPrime could not be read.");
    return reportFailure(context, job, error.message, { record_type: job.recordType });
  }

  // One acknowledgement carries at most 500 records: larger companies are delivered in turns.
  const total = records.length;
  const start = context.cursor.offset < total ? context.cursor.offset : 0;
  const window = splitIntoBatches(records.slice(start))[0] ?? [];
  const next = start + window.length;
  const truncated = start > 0 || next < total;
  const maxAlterId = records.reduce((max, record) => Math.max(max, Number(record.tally_alter_id) || 0), 0);

  const outcome = await reportSynced(context, job, {
    records: window,
    tallyAlterId: maxAlterId ? String(maxAlterId) : null,
    response: {
      record_type: job.recordType, scope: context.scope, total_discovered: total, uploaded_count: window.length, truncated,
      first_record: start, max_alter_id: maxAlterId, since_alter_id: 0, counts, warnings: warnings.slice(0, 20),
    },
  }, {
    status: "synced", recordsSent: window.length, recordsAccepted: window.length, recordsRejected: 0,
    snapshotComplete: !truncated && warnings.length === 0, warnings,
    note: truncated ? `Records ${start + 1} to ${next} of ${total}; the next sync continues`
      : warnings.length ? warnings[0] : null,
  });
  if (outcome.status === "synced") context.cursor.offset = next < total ? next : 0;
  return outcome;
}

// ---------------------------------------------------------------------------
// APP_TO_TALLY
// ---------------------------------------------------------------------------
interface Sent { result: ImportResult }

async function send(context: ClassicContext, report: "All Masters" | "Vouchers", messages: string): Promise<Sent> {
  const body = await context.tally.importData(importEnvelope(report, context.company.name, messages));
  return { result: readImportResponse(body) };
}

function responseOf(result: ImportResult, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ok: result.ok, status: "", created: result.created, altered: result.altered, deleted: result.deleted,
    combined: result.combined, ignored: result.ignored, errors: result.errors, exceptions: result.exceptions,
    lastVchId: result.lastVchId, errorMessage: result.ok ? null : importFailureMessage(result), rawXml: result.rawXml, ...extra,
  };
}

const pushed = (note: string | null = null): Extract<JobOutcome, { status: "synced" }> =>
  ({ status: "synced", recordsSent: 1, recordsAccepted: 1, recordsRejected: 0, snapshotComplete: true, warnings: [], note });

/** Reads the ledger and works out what to send, so that nothing TallyPrime already holds is lost. */
async function preparedLedger(payload: Record<string, unknown>, action: "Create" | "Alter", context: ClassicContext): Promise<LedgerPlan> {
  const name = required(payload, "name");
  const group = required(payload, "parent_group");
  const previous = text(payload, "previous_name");
  let existing = await fetchLedger(context.tally, context.company.name, name);
  let currentName: string | null = null;
  if (previous && previous !== name) {
    const old = await fetchLedger(context.tally, context.company.name, previous);
    // Without this, the details of one party would be written over those of another.
    if (old && existing && !sameName(previous, name)) {
      throw new AgentError("ledger_name_in_use", `"${previous}" was not renamed: TallyPrime already has another ledger called "${name}"`, { retryable: false });
    }
    // Already renamed (by hand, or by this job before its answer was lost): nothing is left to rename.
    if (old && (!existing || sameName(previous, name))) { existing = old; currentName = old.attrs.NAME ?? previous; }
  }
  return planLedger({
    name, currentName,
    // A ledger stays in the group it was put in by hand.
    parentGroup: (existing && childText(existing, "PARENT")) ?? group,
    action: existing ? "Alter" : action,
  }, {
    address: text(payload, "address", 1000), phone: text(payload, "phone", 60), state: text(payload, "state", 100),
    pincode: text(payload, "pincode", 20), country: text(payload, "country", 100), contact_name: text(payload, "contact_name", 200),
    email: text(payload, "email", 200), gstin: text(payload, "gstin", 30),
    gst_registration_type: text(payload, "gst_registration_type", 60), pan: text(payload, "pan", 20),
  }, existing, () => fetchBooksFrom(context.tally, context.company.name));
}

/** Reads the ledger back. TallyPrime counts a ledger as altered even when it dropped a detail. */
async function notKept(plan: LedgerPlan, context: ClassicContext): Promise<string[] | null> {
  if (Object.keys(plan.expected).length === 0) return [];
  try {
    const stored = await fetchLedger(context.tally, context.company.name, plan.input.name);
    return stored ? detailsNotKept(plan.expected, stored) : Object.keys(plan.expected);
  } catch (raw) {
    context.logger.warn("The ledger was stored but could not be read back", { error: toAgentError(raw, "tally_error").message });
    return null;
  }
}

async function pushLedger(job: AgentJob, payload: Record<string, unknown>, context: ClassicContext): Promise<JobOutcome> {
  if (context.scope === "core" && !sameName(required(payload, "parent_group"), RETAILER_GROUP)) {
    return outOfScope(context, job, `only ledgers under ${RETAILER_GROUP} are sent`);
  }
  const plan = await preparedLedger(payload, text(payload, "action") === "alter" ? "Alter" : "Create", context);
  const { result } = await send(context, "All Masters", ledgerXml(plan.input));
  if (!result.ok) return reportFailure(context, job, importFailureMessage(result), responseOf(result));
  // An import that left the old name in place must not count as a rename.
  if (plan.input.currentName && !sameName(plan.input.currentName, plan.input.name)
    && !(await fetchLedger(context.tally, context.company.name, plan.input.name))) {
    return reportFailure(context, job, `TallyPrime did not rename "${plan.input.currentName}" to "${plan.input.name}"`, responseOf(result));
  }
  const missing = await notKept(plan, context);
  const notes = [
    plan.notSent.length ? `Not sent because the value is not valid: ${plan.notSent.join(", ")}` : null,
    missing?.length ? `TallyPrime did not keep: ${missing.join(", ")}` : null,
    missing === null ? "The ledger could not be read back to check its details" : null,
  ].filter(Boolean);
  if (notes.length) context.logger.warn("A ledger was stored without all of its details", { job_id: job.id, fields_not_sent: plan.notSent, fields_not_kept: missing });
  return reportSynced(context, job, {
    response: responseOf(result, {
      details_checked: missing !== null, details_stored: Object.keys(plan.expected).filter((key) => missing !== null && !missing.includes(key)),
      fields_not_sent: plan.notSent, fields_not_kept: missing ?? [],
    }),
  }, pushed(notes.length ? notes.join("; ") : null));
}

/**
 * Core scope: a product contributes its unit, nothing else. The unit is created
 * only when TallyPrime does not list it, so a unit set up by hand is not touched.
 */
async function pushUnit(job: AgentJob, payload: Record<string, unknown>, context: ClassicContext): Promise<JobOutcome> {
  const unit = text(payload, "unit", 60);
  if (!unit) return outOfScope(context, job, "stock items are not sent, and this product names no unit");
  let present = false;
  try {
    const spec = MASTER_COLLECTIONS.units;
    const listed = readMasters(await context.tally.exportCollection(spec, context.company.name), spec.element, [], "units");
    present = listed.some((item) => sameName(item.name, unit));
  } catch (raw) {
    const error = toAgentError(raw, "tally_error");
    if (UNREACHABLE.has(error.code) || error.code === "tally_timeout" || error.code === "tally_http_error") throw error;
    // The list could not be read. Sending a unit that exists stores nothing new, so go on.
  }
  const extra = { scope: "core", unit, stock_item_sent: false };
  if (present) {
    return reportSynced(context, job, { response: { ok: true, ...extra, unit_created: false } },
      pushed(`Unit "${unit}" is already in TallyPrime; the stock item itself is outside the sync scope`));
  }
  const { result } = await send(context, "All Masters", unitXml(unit));
  if (!result.ok) return reportFailure(context, job, `The unit could not be created: ${importFailureMessage(result)}`, responseOf(result, extra));
  return reportSynced(context, job, { response: responseOf(result, { ...extra, unit_created: true }) },
    pushed(`Unit "${unit}" was created; the stock item itself is outside the sync scope`));
}

async function pushStockItem(job: AgentJob, payload: Record<string, unknown>, context: ClassicContext): Promise<JobOutcome> {
  if (context.scope === "core") return pushUnit(job, payload, context);
  const group = text(payload, "parent_group");
  const item = {
    name: required(payload, "name"),
    // "Primary" is how QuickApp says "top level"; TallyPrime has no stock group of that name.
    parentGroup: group && !sameName(group, "Primary") ? group : null,
    unit: text(payload, "unit", 60),
    action: text(payload, "action") === "alter" ? "Alter" as const : "Create" as const,
  };
  const notSentFields = ["hsn_code", "gst_rate", "sku"].filter((key) => payload[key] !== undefined && payload[key] !== null && payload[key] !== "");
  let { result } = await send(context, "All Masters", stockItemXml(item));
  let createdGroup = false;
  let createdUnit = false;
  // The job names its group and its unit; when TallyPrime says one does not exist it is created, then the item is sent again.
  for (let round = 0; !result.ok && round < 2; round += 1) {
    const group2 = missingName(result, "Stock Group");
    const unit2 = missingName(result, "Unit");
    if (!createdGroup && item.parentGroup && group2 && sameName(group2, item.parentGroup)) {
      const made = (await send(context, "All Masters", stockGroupXml(item.parentGroup))).result;
      if (!made.ok) return reportFailure(context, job, `The stock group could not be created: ${importFailureMessage(made)}`, responseOf(made));
      createdGroup = true;
    } else if (!createdUnit && item.unit && unit2 && sameName(unit2, item.unit)) {
      const made = (await send(context, "All Masters", unitXml(item.unit))).result;
      if (!made.ok) return reportFailure(context, job, `The unit could not be created: ${importFailureMessage(made)}`, responseOf(made));
      createdUnit = true;
    } else break;
    result = (await send(context, "All Masters", stockItemXml(item))).result;
  }
  const extra = { created_stock_group: createdGroup ? item.parentGroup : null, created_unit: createdUnit ? item.unit : null, fields_not_sent: notSentFields };
  if (!result.ok) return reportFailure(context, job, importFailureMessage(result), responseOf(result, extra));
  const notes = [createdGroup ? `Stock group "${item.parentGroup}" was created` : null, createdUnit ? `Unit "${item.unit}" was created` : null].filter(Boolean);
  return reportSynced(context, job, { response: responseOf(result, extra) }, pushed(notes.length ? notes.join("; ") : null));
}

// ---------------------------------------------------------------------------
// Vouchers
// ---------------------------------------------------------------------------
/** A ledger the job names, to be created when TallyPrime says it does not exist. */
interface LedgerFix { name: string; xml: () => string | Promise<string>; what: string }
interface VoucherSent {
  result: ImportResult;
  /** Names of the ledgers that were created, by what they are ("party ledger", "sales ledger"). */
  created: Record<string, string>;
  /** The date the voucher carries in TallyPrime when its own date was refused. */
  movedTo: string | null;
  /** Set when a prerequisite could not be created. */
  failure: { message: string; result: ImportResult } | null;
}

/**
 * Sends one voucher. TallyPrime's refusal is final, with two exceptions that
 * are repaired and followed by one more attempt each: a missing ledger from
 * `fixes`, and a date TallyPrime does not take (Educational mode). A refusal
 * means TallyPrime stored nothing, so sending again cannot duplicate the voucher.
 */
async function sendVoucher(
  context: ClassicContext, original: { date: string; narration: string | null },
  build: (date: string, narration: string | null) => string, fixes: LedgerFix[],
): Promise<VoucherSent> {
  const created: Record<string, string> = {};
  let date = original.date;
  let narration = original.narration;
  let movedTo: string | null = null;
  let candidates: string[] | null = null;
  let result = (await send(context, "Vouchers", build(date, narration))).result;
  for (let round = 0; !result.ok && round < fixes.length + 2; round += 1) {
    const missing = missingName(result, "Ledger");
    const fix = missing ? fixes.find((item) => sameName(item.name, missing) && !(item.what in created)) : undefined;
    if (fix) {
      const made = (await send(context, "All Masters", await fix.xml())).result;
      if (!made.ok) return { result, created, movedTo, failure: { message: `The ${fix.what} could not be created: ${importFailureMessage(made)}`, result: made } };
      created[fix.what] = fix.name;
    } else if (dateRefused(result)) {
      candidates ??= educationalDates(original.date);
      const next = candidates.shift();
      if (!next) break;
      date = next;
      movedTo = next;
      narration = [original.narration, `Original date: ${displayDate(original.date)}`].filter(Boolean).join(" | ").slice(0, 500);
    } else break;
    result = (await send(context, "Vouchers", build(date, narration))).result;
  }
  return { result, created, movedTo: result.ok ? movedTo : null, failure: null };
}

const dateExtra = (sent: VoucherSent, original: string) =>
  sent.movedTo ? { original_date: isoDay(original), date_sent: sent.movedTo, date_moved_for: "TallyPrime Educational mode" } : {};
const dateNote = (sent: VoucherSent, original: string) =>
  sent.movedTo ? `Dated ${displayDate(sent.movedTo)} in TallyPrime (Educational mode); its own date is ${displayDate(original)}` : null;

function salesInput(job: AgentJob, payload: Record<string, unknown>): SalesVoucherInput {
  const total = amount(payload, "total_amount");
  if (total === null || total <= 0) throw bad("The invoice has no total amount");
  const salesLedger = required(payload, "sales_ledger_name");

  const items: SalesItem[] = [];
  for (const raw of Array.isArray(payload.items) ? payload.items : []) {
    if (!isObject(raw)) throw bad("An invoice line could not be read");
    const quantityValue = amount(raw, "quantity");
    const rate = amount(raw, "rate");
    const lineAmount = amount(raw, "amount");
    if (quantityValue === null || quantityValue <= 0 || rate === null || rate < 0 || lineAmount === null || lineAmount < 0) {
      throw bad("An invoice line has no usable quantity, rate or amount");
    }
    items.push({ name: required(raw, "stock_item_name"), quantity: quantityValue, rate, amount: lineAmount, unit: text(raw, "unit", 60) });
  }

  const otherLines: LedgerLine[] = [];
  let taxes = 0;
  for (const raw of Array.isArray(payload.taxes) ? payload.taxes : []) {
    // The shape of a tax line is not known yet (QuickApp has only sent empty lists).
    const ledger = isObject(raw) ? text(raw, "ledger_name") : null;
    const value = isObject(raw) ? amount(raw, "amount") : null;
    if (!ledger || value === null || value < 0) throw bad("A tax line has no ledger_name and amount; this connector cannot post it");
    if (value > 0) otherLines.push({ ledger, amount: value, debit: false });
    taxes += value;
  }
  const discount = amount(payload, "discount_amount") ?? 0;
  if (discount < 0) throw bad("The discount is negative");
  if (discount > 0) otherLines.push({ ledger: required(payload, "discount_ledger_name"), amount: discount, debit: true });

  const itemsTotal = items.reduce((sum, item) => sum + item.amount, 0);
  const input: SalesVoucherInput = {
    remoteId: `quickapp-${(job.externalId ?? job.id).replace(/[^A-Za-z0-9_.:-]/g, "")}`,
    date: required(payload, "date", 40), voucherNumber: required(payload, "voucher_number", 60),
    narration: text(payload, "narration", 500), party: required(payload, "party_ledger_name"),
    salesLedger, total, items, otherLines,
    // Without lines the whole taxable value goes to the sales ledger.
    salesAmount: items.length ? itemsTotal : total - taxes + discount,
  };
  if (!items.length && input.salesAmount <= 0) throw bad("The invoice has no taxable value");

  // Whatever is left is rounding; anything larger is a mistake and is not sent.
  const difference = salesImbalance(input) / 100;
  if (Math.abs(difference) > MAX_ROUND_OFF) {
    throw bad(`The invoice does not add up: its lines differ from the total by ${Math.abs(difference).toFixed(2)}`);
  }
  if (difference !== 0) {
    // Debits exceed credits when the total was rounded up: credit the round-off ledger.
    otherLines.push({ ledger: required(payload, "round_off_ledger_name"), amount: Math.abs(difference), debit: difference < 0 });
  }
  if (salesImbalance(input) !== 0) throw bad("The invoice does not add up");
  return input;
}

async function pushSales(job: AgentJob, payload: Record<string, unknown>, context: ClassicContext): Promise<JobOutcome> {
  if (!ruleEnabled(context.syncConfig, "invoices_app_to_tally")) {
    return reportFailure(context, job, "Sending invoices to Tally is switched off in QuickApp's sync rules");
  }
  if (context.scope === "core") {
    if (Array.isArray(payload.items) && payload.items.length > 0) return outOfScope(context, job, "orders with item lines are not sent");
    if ((amount(payload, "discount_amount") ?? 0) > 0) return outOfScope(context, job, "orders with a discount are not sent");
  }
  const input = salesInput(job, payload);
  const details = isObject(payload.party_details) ? payload.party_details : null;
  const fixes: LedgerFix[] = [{ name: input.salesLedger, what: "sales ledger", xml: () => ledgerXml({ name: input.salesLedger, parentGroup: SALES_GROUP, action: "Create" }) }];
  if (details && text(details, "parent_group")) {
    fixes.unshift({
      name: input.party, what: "party ledger",
      xml: async () => ledgerXml((await preparedLedger({ ...details, name: input.party }, "Create", context)).input),
    });
  }
  const sent = await sendVoucher(context, input, (date, narration) => salesVoucherXml({ ...input, date, narration }), fixes);
  if (sent.failure) return reportFailure(context, job, sent.failure.message, responseOf(sent.failure.result));
  const { result } = sent;
  const extra = {
    created_party_ledger: sent.created["party ledger"] ?? null, created_sales_ledger: sent.created["sales ledger"] ?? null,
    ...dateExtra(sent, input.date),
  };
  if (!result.ok) return reportFailure(context, job, importFailureMessage(result), responseOf(result, extra));
  const notes = [...Object.values(sent.created).map((name) => `Ledger "${name}" was created`), dateNote(sent, input.date)].filter(Boolean);
  return reportSynced(context, job, {
    response: responseOf(result, extra),
    tallyGuid: result.lastVchId && result.lastVchId !== "0" ? result.lastVchId : null,
  }, pushed(notes.length ? notes.join("; ") : null));
}

async function pushReceipt(job: AgentJob, payload: Record<string, unknown>, context: ClassicContext): Promise<JobOutcome> {
  if (!ruleEnabled(context.syncConfig, "receipts_app_to_tally")) {
    return reportFailure(context, job, "Sending receipts to Tally is switched off in QuickApp's sync rules");
  }
  const value = amount(payload, "amount");
  if (value === null || value <= 0) throw bad("The receipt has no amount");
  const input = {
    remoteId: `quickapp-${(job.externalId ?? job.id).replace(/[^A-Za-z0-9_.:-]/g, "")}`,
    date: required(payload, "date", 40), voucherNumber: required(payload, "voucher_number", 60),
    narration: text(payload, "narration", 500), party: required(payload, "party_ledger_name"),
    cashOrBank: required(payload, "cash_bank_ledger_name"), amount: value,
  };
  // The party is never created here: a receipt is sent only for a retailer that is already in TallyPrime.
  const sent = await sendVoucher(context, input, (date, narration) => receiptVoucherXml({ ...input, date, narration }), []);
  const { result } = sent;
  const extra = dateExtra(sent, input.date);
  if (!result.ok) return reportFailure(context, job, importFailureMessage(result), responseOf(result, extra));
  return reportSynced(context, job, {
    response: responseOf(result, extra), tallyGuid: result.lastVchId && result.lastVchId !== "0" ? result.lastVchId : null,
  }, pushed(dateNote(sent, input.date)));
}

async function runPush(job: AgentJob, context: ClassicContext): Promise<JobOutcome> {
  const voucher = job.recordType === "SALES_VOUCHER" || job.recordType === "RECEIPT_VOUCHER";
  try {
    if (!isObject(job.payload)) throw bad("The job carries no data");
    // Never write into a company other than the one this agent works with.
    await assertSameCompany(context.tally, context.company.guid, context.preferredCompanyName);
    if (job.recordType === "LEDGER") {
      if (!ruleEnabled(context.syncConfig, "retailers_app_to_tally")) {
        return await reportFailure(context, job, "Sending retailers to Tally is switched off in QuickApp's sync rules");
      }
      return await pushLedger(job, job.payload, context);
    }
    if (job.recordType === "STOCK_ITEM") return await pushStockItem(job, job.payload, context);
    if (job.recordType === "SALES_VOUCHER") return await pushSales(job, job.payload, context);
    return await pushReceipt(job, job.payload, context);
  } catch (raw) {
    const error = toAgentError(raw, "tally_error");
    if (isAuthError(error)) throw error;
    context.logger.warn("The record could not be written to TallyPrime", { job_id: job.id, code: error.code, error: error.message });
    // Nothing reached TallyPrime: leave the job for the next round.
    if (UNREACHABLE.has(error.code)) return notSent("TallyPrime could not be reached.");
    if (error.code === "tally_company_changed") return notSent("Another company is open in TallyPrime.");
    if (error.code === "tally_timeout") {
      // Masters are identified by name, so sending one again is harmless. A voucher may already be stored.
      if (!voucher) return notSent("TallyPrime did not answer in time.");
      return reportFailure(context, job, VOUCHER_UNCERTAIN);
    }
    return reportFailure(context, job, error.message);
  }
}

// ---------------------------------------------------------------------------
export async function runClassicJob(job: AgentJob, context: ClassicContext): Promise<JobOutcome> {
  if (job.direction === "TALLY_TO_APP" && CLASSIC_PULL_TYPES.includes(job.recordType)) return runPull(job, context);
  if (job.direction === "APP_TO_TALLY" && CLASSIC_PUSH_TYPES.includes(job.recordType)) return runPush(job, context);
  return reportFailure(context, job, `This connector version cannot process ${job.recordType} (${job.direction || "no direction"}) jobs`);
}
