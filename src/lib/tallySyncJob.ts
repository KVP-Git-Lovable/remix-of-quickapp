// What one row of tally_sync_queue means, in plain words. Pure functions, no React and no Supabase.
// The texts and fields read here are written by the connector (tally-agent/src/jobs/classic.ts).
import { format, isValid, parseISO } from 'date-fns';

export interface SyncJob {
  direction: string;
  record_type: string;
  status: string;
  payload: Record<string, unknown> | null;
  tally_response: Record<string, unknown> | null;
  error_message: string | null;
  /** Only on the hardened database, whose answers carry no count. */
  records_received?: number;
  created_at: string;
  synced_at: string | null;
}

export interface SyncJobStory {
  title: string;
  /** "QuickApp → TallyPrime" or the other way round. */
  route: string;
  statusLabel: string;
  tone: 'ok' | 'bad' | 'wait';
  /** One or two sentences: what happened. */
  summary: string;
  /** Only for a failure: what the person can do. */
  help: string | null;
  factsTitle: string;
  facts: { label: string; value: string }[];
  items: { name: string; quantity: string; amount: string }[];
  notes: string[];
}

type Data = Record<string, unknown>;

const RETAILER_GROUP = 'sundry debtors';
const DETAIL_LABELS: Record<string, string> = {
  contact_name: 'Contact person', phone: 'Phone', alternate_phone: 'Other phone', email: 'Email',
  address: 'Address', state: 'State', pincode: 'PIN code', country: 'Country',
  gstin: 'GST number', gst_registration_type: 'GST registration', pan: 'PAN',
  hsn_code: 'HSN code', gst_rate: 'GST rate', sku: 'SKU', barcode: 'Barcode', product_number: 'Product number', description: 'Description',
  unit: 'Unit', alternate_unit: 'Second unit', supply_type: 'Goods or service', standard_price: 'Price', standard_cost: 'Cost',
};

const object = (value: unknown): Data => (value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string => (typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '');
const number = (value: unknown): number | null => {
  const parsed = text(value) === '' ? NaN : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const label = (field: unknown) => DETAIL_LABELS[text(field)] ?? text(field).replace(/_/g, ' ');
const plural = (value: number, one: string, many = `${one}s`) => `${value.toLocaleString('en-IN')} ${value === 1 ? one : many}`;

function rupees(value: unknown): string {
  const amount = number(value);
  return amount === null ? '' : `₹${amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** A plain date stays on its day; a timestamp is shown on this device's clock. */
function day(value: unknown): string {
  const parsed = parseISO(text(value));
  return isValid(parsed) ? format(parsed, 'd MMM yyyy') : text(value);
}

const facts = (...rows: [string, string][]) => rows.filter(([, value]) => value !== '').map(([name, value]) => ({ label: name, value }));

/** Says why a job failed. The original message stays visible under the technical details. */
export function explainFailure(message: string | null, voucher = ''): { reason: string; help: string } {
  const raw = (message ?? '').trim();
  const missing = /\b(Ledger|Stock Group|Stock Item|Unit|Godown|Cost Centre|Voucher Type)s? '([^']*)' does not exist/i.exec(raw);
  if (/may or may not have been saved/i.test(raw)) {
    return {
      reason: 'TallyPrime did not answer in time, so it is not known whether this entry was saved.',
      help: `Look for ${voucher ? `entry ${voucher}` : 'this entry'} in TallyPrime first. Retry only if it is not there, otherwise it could be entered twice.`,
    };
  }
  if (/^Outside this connector's sync scope/i.test(raw)) {
    const reason = /item lines/i.test(raw) ? 'Orders that list their products are not sent to TallyPrime with the current connector settings.'
      : /discount/i.test(raw) ? 'Orders with a discount are not sent to TallyPrime with the current connector settings.'
      : /stock items/i.test(raw) ? 'Products are not sent to TallyPrime with the current connector settings.'
      : /only ledgers under/i.test(raw) ? 'Only retailers, distributors, customers and vendors are sent to TallyPrime with the current connector settings.'
      : 'This kind of record is not sent to TallyPrime with the current connector settings.';
    return { reason, help: 'Nothing was changed in TallyPrime. Retrying gives the same result unless the settings change.' };
  }
  if (missing) {
    const [, kind, name] = missing;
    const what = { ledger: 'account (ledger)', 'stock group': 'product group', 'stock item': 'product', unit: 'unit', godown: 'warehouse (godown)' }[kind.toLowerCase()] ?? kind.toLowerCase();
    return {
      reason: `TallyPrime has no ${what} called "${name}".`,
      // "Primary" is TallyPrime's own word for the top level: nobody can create a group of that name.
      help: kind.toLowerCase() === 'stock group' && name.toLowerCase() === 'primary'
        ? 'An older connector sent this. The current connector no longer asks for this group.'
        : `Create it in TallyPrime with exactly this name, then retry.`,
    };
  }
  if (/switched off in QuickApp's sync rules/i.test(raw)) {
    return { reason: 'Sending this kind of record is switched off in QuickApp.', help: 'Switch it on under Bidirectional Sync Rules, then retry.' };
  }
  if (/already has another (ledger|stock item) called/i.test(raw)) {
    const product = /stock item called/i.test(raw);
    return { reason: `The ${product ? 'product' : 'account'} was not renamed, because TallyPrime already has another ${product ? 'product' : 'account'} with the new name.`, help: 'Use a different name for one of the two, then retry.' };
  }
  if (/voucher date is missing/i.test(raw)) {
    return { reason: 'TallyPrime did not accept the date of this entry.', help: 'Check that the date is inside the financial year open in TallyPrime, then retry.' };
  }
  if (/accepted the request but stored nothing/i.test(raw)) {
    return { reason: 'TallyPrime received this record but did not save it.', help: 'Check in TallyPrime whether the record can be entered by hand, then retry.' };
  }
  if (/exception\(s\) without a reason/i.test(raw)) {
    return { reason: 'TallyPrime refused this record without saying why. Nothing was saved.', help: 'In TallyPrime, press Alt+O (Import) and open Exceptions: the reason is listed there. Correct it, then retry.' };
  }
  if (!raw) return { reason: 'No reason was given.', help: 'Retry. If it fails again, contact support.' };
  return { reason: `The reason given was: ${raw}`, help: 'Retry. If it fails again, contact support with the technical details below.' };
}

const PULLS: Record<string, string> = {
  RUN_SYNC: 'Full sync from TallyPrime', PULL_MASTERS: 'Accounts from TallyPrime', PULL_OUTSTANDING: 'Outstanding balances from TallyPrime',
};

interface Parts { title: string; done: string; factsTitle?: string; facts?: SyncJobStory['facts']; items?: SyncJobStory['items']; notes?: string[]; voucher?: string }

function describePull(job: SyncJob, payload: Data, response: Data): Parts {
  const counts = object(response.counts);
  const core = response.scope === 'core';
  const total = number(response.total_discovered);
  const received = number(response.uploaded_count) ?? (job.status === 'synced' ? job.records_received ?? null : null);
  const ledgers = (number(counts.ledgers) ?? 0) + (number(counts.tax_ledgers) ?? 0);
  const units = number(counts.units) ?? 0;
  const products = number(counts.stock_items) ?? 0;
  // Connectors before 0.7.0 leave the products out.
  const withProducts = !core || response.stock_items_included === true;
  const godowns = number(counts.godowns) ?? 0;
  const partial = response.truncated === true && received !== null && total !== null;
  const first = (number(response.first_record) ?? 0) + 1;

  return {
    title: `${PULLS[job.record_type] ?? 'Data from TallyPrime'}${payload.auto === true ? ' (automatic)' : ''}`,
    done: received === null ? 'QuickApp read the latest data from TallyPrime.'
      : partial ? `QuickApp received ${plural(received, 'record')} from TallyPrime: numbers ${first.toLocaleString('en-IN')} to ${(first + received - 1).toLocaleString('en-IN')} of ${total!.toLocaleString('en-IN')}. The next sync continues from there.`
      : `QuickApp received the latest list from TallyPrime: ${plural(received, 'record')}.`,
    factsTitle: partial ? 'Found in TallyPrime' : 'What was received',
    facts: Object.keys(counts).length === 0 ? [] : facts(
      ['Accounts (ledgers)', `${ledgers.toLocaleString('en-IN')} – retailers, suppliers, cash, bank and others`],
      ['Units of measure', units.toLocaleString('en-IN')],
      ['Products (stock items)', withProducts ? products.toLocaleString('en-IN') : 'Not included in this sync'],
      ['Warehouses (godowns)', core ? 'Not included in this sync' : godowns.toLocaleString('en-IN')],
    ),
    notes: [
      ...(received === null ? [] : ['The whole list is read again at every sync, so these numbers do not mean that everything changed. Only retailers linked to a TallyPrime account get their balance and contact details from it.'
        + (core && withProducts ? ' Stock quantities are not taken over.' : '')]),
      ...list(response.warnings).map(text).filter(Boolean).map((warning) => `TallyPrime could not give everything: ${warning}`),
    ],
  };
}

function describeLedger(payload: Data, response: Data): Parts {
  const retailer = text(payload.parent_group).toLowerCase() === RETAILER_GROUP;
  const name = text(payload.name) || 'Unnamed';
  // Distributors, institutional customers and vendors say what they are.
  const what = text(payload.party_kind) || (retailer ? 'retailer' : 'account');
  const before = text(payload.previous_name);
  const renamed = before !== '' && before !== name;
  const notSent = list(response.fields_not_sent).map(label);
  const notKept = [...list(response.fields_not_kept), ...list(response.not_kept)].map(label);
  return {
    title: `${what.charAt(0).toUpperCase()}${what.slice(1)}: ${name}`,
    done: response.agreed === true || payload.agreed === true ? `This ${what} already had the same details in QuickApp and TallyPrime, so nothing had to change.`
      : (number(response.created) ?? 0) > 0 ? `This ${what} was added to TallyPrime as a new account.`
      : renamed ? `This ${what} was renamed in TallyPrime from "${before}" to "${name}".`
      : `The details of this ${what} were updated in TallyPrime.`,
    factsTitle: 'Details in QuickApp',
    facts: facts(
      ['Name', name], ...(renamed ? [['Earlier name', before] as [string, string]] : []),
      ...['contact_name', 'phone', 'alternate_phone', 'email', 'address', 'state', 'pincode', 'country', 'gstin', 'pan']
        .map((field): [string, string] => [label(field), text(payload[field])]),
    ),
    notes: [
      ...(notSent.length ? [`Not sent, because it is not valid in QuickApp: ${notSent.join(', ')}.`] : []),
      ...(notKept.length ? [`TallyPrime did not save: ${notKept.join(', ')}.`] : []),
      ...(response.details_checked === false ? ['The details could not be checked in TallyPrime afterwards.'] : []),
    ],
  };
}

function describeVoucher(job: SyncJob, payload: Data, response: Data): Parts {
  const sale = job.record_type === 'SALES_VOUCHER';
  const party = text(payload.party_ledger_name) || 'an unnamed retailer';
  const voucher = text(payload.voucher_number);
  const amount = rupees(sale ? payload.total_amount : payload.amount);
  const added = (number(response.created) ?? 0) > 0 || (number(response.altered) ?? 0) === 0;
  const money = amount ? ` of ${amount}` : '';
  const items = list(payload.items).map(object).map((item) => ({
    name: text(item.stock_item_name) || 'Unnamed product',
    quantity: [text(item.quantity), text(item.unit)].filter(Boolean).join(' '),
    amount: rupees(item.amount),
  }));
  const created = [response.created_party_ledger, response.created_sales_ledger].map(text).filter(Boolean);
  const discount = number(payload.discount_amount) ?? 0;
  return {
    title: sale ? `Order from ${party}` : `Payment from ${party}`,
    done: `The ${sale ? 'order' : 'payment'}${money} from ${party} was ${added ? 'saved' : 'updated'} in TallyPrime as a ${sale ? 'sales entry' : 'receipt'}.`,
    factsTitle: sale ? 'Order details' : 'Payment details',
    facts: facts(
      ['Retailer', party], ['Amount', amount], ...(discount > 0 ? [['Discount', rupees(discount)] as [string, string]] : []),
      ['Date', day(payload.date)], ['Entry number in TallyPrime', voucher],
      sale ? ['Recorded under', text(payload.sales_ledger_name)] : ['Received in', text(payload.cash_bank_ledger_name)],
    ),
    items,
    notes: [
      ...(text(response.date_sent) ? [`TallyPrime is in Educational mode and did not accept ${day(response.original_date)}, so the entry is dated ${day(response.date_sent)} there.`] : []),
      ...(created.length ? [`Also added to TallyPrime, because it was missing: ${created.join(', ')}.`] : []),
    ],
    voucher,
  };
}

function describeProduct(payload: Data, response: Data): Parts {
  const name = text(payload.name) || 'Unnamed';
  const unit = text(response.unit) || text(payload.unit);
  const rate = text(payload.gst_rate);
  const per = unit ? ` per ${unit}` : '';
  const price = rupees(payload.standard_price);
  const cost = rupees(payload.standard_cost);
  const before = text(payload.previous_name);
  const notSent = list(response.fields_not_sent);
  const notKept = list(response.fields_not_kept).map(label);
  const created = [response.created_stock_group, response.created_unit].map(text).filter(Boolean);
  return {
    title: `Product: ${name}`,
    done: response.stock_item_sent === false
      ? `Only the unit "${unit}" of this product ${response.unit_created === true ? 'was added to TallyPrime' : 'was needed, and TallyPrime already has it'}. The product itself is not sent with the current connector settings.`
      : (response.new_item ?? (number(response.created) ?? 0) > 0) === true ? 'This product was added to TallyPrime.'
      : before && before !== name ? `This product was renamed in TallyPrime from "${before}" to "${name}".` : 'This product was updated in TallyPrime.',
    factsTitle: 'Details in QuickApp',
    facts: facts(['Product', name], ['Product group', text(payload.parent_group).toLowerCase() === 'primary' ? '' : text(payload.parent_group)],
      ['Unit', unit], ['Second unit', text(payload.alternate_unit) && `1 ${text(payload.alternate_unit)} = ${text(payload.alternate_conversion)} ${unit}`],
      ['SKU', text(payload.sku)], ['Barcode', text(payload.barcode)], ['Product number', text(payload.product_number)], ['Description', text(payload.description)],
      ['HSN code', text(payload.hsn_code)], ['GST rate', rate ? `${rate}%` : ''], ['Goods or service', text(payload.supply_type)],
      ['Price', price && price + per], ['Cost', cost && cost + per]),
    notes: [
      ...(created.length ? [`Also added to TallyPrime, because it was missing: ${created.join(', ')}.`] : []),
      ...(notSent.includes('hsn_code') ? [`The HSN code "${text(payload.hsn_code)}" was not sent: it must have 4, 6 or 8 digits. Correct it on the product; it is then sent by itself.`] : []),
      ...(notSent.some((field) => field !== 'hsn_code') ? [`Not sent, because TallyPrime cannot use it for this product: ${notSent.filter((field) => field !== 'hsn_code').map(label).join(', ')}.`] : []),
      ...(notKept.length ? [`TallyPrime did not save: ${notKept.join(', ')}.`] : []),
      ...(response.details_checked === false ? ['The details could not be checked in TallyPrime afterwards.'] : []),
    ],
  };
}

/**
 * The connector's default settings leave out orders with product lines or a
 * discount. The page cannot see those settings, hence "may".
 */
function retryLimit(job: SyncJob, payload: Data): string {
  if (/^Outside this connector's sync scope/i.test(job.error_message ?? '')) return '';
  const what = job.record_type === 'SALES_VOUCHER' && list(payload.items).length > 0 ? 'Orders that list their products'
    : job.record_type === 'SALES_VOUCHER' && (number(payload.discount_amount) ?? 0) > 0 ? 'Orders with a discount' : '';
  return what ? ` ${what} may be left out by the connector settings; then a retry does not send this either.` : '';
}

export function describeSyncJob(job: SyncJob): SyncJobStory {
  const payload = object(job.payload);
  // A repeated sync reuses its row: until it has finished, the row still holds the answer of the time before.
  const response = job.status === 'synced' ? object(job.tally_response) : {};
  const pull = job.direction === 'TALLY_TO_APP';
  const parts: Parts = pull ? describePull(job, payload, response)
    : job.record_type === 'LEDGER' ? describeLedger(payload, response)
    : job.record_type === 'SALES_VOUCHER' || job.record_type === 'RECEIPT_VOUCHER' ? describeVoucher(job, payload, response)
    : job.record_type === 'STOCK_ITEM' ? describeProduct(payload, response)
    : { title: text(payload.name) || 'Record for TallyPrime', done: 'This record was sent to TallyPrime.' };

  const last = pull && job.synced_at ? ` The last one finished on ${format(new Date(job.synced_at), "d MMM yyyy 'at' h:mm a")}.` : '';
  const failure = job.status === 'failed' ? explainFailure(job.error_message, parts.voucher) : null;
  const state: Pick<SyncJobStory, 'statusLabel' | 'tone' | 'summary'> =
    job.status === 'synced' ? { statusLabel: 'Completed', tone: 'ok', summary: parts.done }
    : failure ? { statusLabel: 'Not completed', tone: 'bad', summary: failure.reason }
    : job.status === 'processing' ? { statusLabel: 'In progress', tone: 'wait', summary: `The connector is working on this now.${last}` }
    : { statusLabel: 'Waiting', tone: 'wait', summary: `This is waiting for the connector and goes through by itself while TallyPrime is open and connected.${last}` };

  return {
    title: parts.title,
    route: pull ? 'TallyPrime → QuickApp' : 'QuickApp → TallyPrime',
    ...state,
    help: failure ? failure.help + retryLimit(job, payload) : null,
    factsTitle: parts.factsTitle ?? 'Details',
    facts: parts.facts ?? [],
    items: parts.items ?? [],
    notes: job.status === 'synced' ? parts.notes ?? [] : [],
  };
}
