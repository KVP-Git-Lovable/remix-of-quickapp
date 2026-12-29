import { describe, expect, it } from 'vitest';
import { describeSyncJob, explainFailure, type SyncJob } from './tallySyncJob';

const job = (over: Partial<SyncJob>): SyncJob => ({
  direction: 'APP_TO_TALLY', record_type: 'LEDGER', status: 'synced', payload: {}, tally_response: {},
  error_message: null, created_at: '2026-12-16T05:40:00Z', synced_at: '2026-12-16T05:44:06Z', ...over,
});
const value = (story: ReturnType<typeof describeSyncJob>, label: string) => story.facts.find((fact) => fact.label === label)?.value;

const pull = (response: Record<string, unknown>, over: Partial<SyncJob> = {}) => job({
  direction: 'TALLY_TO_APP', record_type: 'RUN_SYNC', payload: { auto: true },
  tally_response: {
    record_type: 'RUN_SYNC', scope: 'core', truncated: false, warnings: [], first_record: 0, uploaded_count: 141, total_discovered: 141,
    counts: { units: 2, groups: 28, godowns: 1, ledgers: 139, records: 142, stock_items: 0, tax_ledgers: 0 }, ...response,
  }, ...over,
});

describe('a sync from TallyPrime', () => {
  it('says what was received, and what is not part of the sync', () => {
    const story = describeSyncJob(pull({}));
    expect(story.title).toBe('Full sync from TallyPrime (automatic)');
    expect(story.route).toBe('TallyPrime → QuickApp');
    expect(story.statusLabel).toBe('Completed');
    expect(story.summary).toBe('QuickApp received the latest list from TallyPrime: 141 records.');
    expect(value(story, 'Accounts (ledgers)')).toMatch(/^139 /);
    expect(value(story, 'Units of measure')).toBe('2');
    // Godowns are counted by the connector but not delivered in the core scope.
    expect(value(story, 'Warehouses (godowns)')).toBe('Not included in this sync');
    expect(value(story, 'Products (stock items)')).toBe('Not included in this sync');
  });
  it('shows products when they are part of the sync', () => {
    const story = describeSyncJob(pull({ scope: 'full', counts: { ledgers: 1, units: 1, stock_items: 12, godowns: 1 } }));
    expect(value(story, 'Products (stock items)')).toBe('12');
    const core = describeSyncJob(pull({ stock_items_included: true, counts: { ledgers: 1, units: 1, stock_items: 45, godowns: 1 } }));
    expect(value(core, 'Products (stock items)')).toBe('45');
    expect(value(core, 'Warehouses (godowns)')).toBe('Not included in this sync');
    expect(core.notes.join(' ')).toContain('Stock quantities are not taken over.');
  });
  it('says which part of a long list came', () => {
    const story = describeSyncJob(pull({ truncated: true, uploaded_count: 500, first_record: 500, total_discovered: 1200 }));
    expect(story.summary).toContain('numbers 501 to 1,000 of 1,200');
    expect(story.factsTitle).toBe('Found in TallyPrime');
  });
  it('passes warnings on and copes with an answer without counts', () => {
    expect(describeSyncJob(pull({ warnings: ['balances are missing'] })).notes.join(' ')).toContain('balances are missing');
    const old = describeSyncJob(pull({}, { tally_response: null, payload: null }));
    expect(old.title).toBe('Full sync from TallyPrime');
    expect(old.summary).toBe('QuickApp read the latest data from TallyPrime.');
    expect(old.facts).toEqual([]);
    expect(describeSyncJob(pull({}, { tally_response: null, records_received: 1 })).summary).toContain('1 record.');
  });
  it('does not present the answer of the time before as the result of a waiting sync', () => {
    const story = describeSyncJob(pull({}, { status: 'pending' }));
    expect(story.statusLabel).toBe('Waiting');
    expect(story.facts).toEqual([]);
    expect(story.notes).toEqual([]);
    expect(story.summary).toContain('The last one finished on 16 Dec 2026');
  });
});

describe('a retailer', () => {
  const payload = { name: 'Demo Stores', parent_group: 'Sundry Debtors', action: 'alter', phone: '9000000000', gstin: null, state: 'Karnataka' };
  it('tells a new account from an updated one by what TallyPrime did, not by what was asked', () => {
    expect(describeSyncJob(job({ payload, tally_response: { created: 1, altered: 0 } })).summary).toBe('This retailer was added to TallyPrime as a new account.');
    expect(describeSyncJob(job({ payload: { ...payload, action: 'create' }, tally_response: { created: 0, altered: 1 } })).summary).toBe('The details of this retailer were updated in TallyPrime.');
  });
  it('lists the details that were filled in', () => {
    const story = describeSyncJob(job({ payload, tally_response: { altered: 1 } }));
    expect(story.title).toBe('Retailer: Demo Stores');
    expect(story.facts.map((fact) => fact.label)).toEqual(['Name', 'Phone', 'State']);
  });
  it('names the details that did not arrive', () => {
    const story = describeSyncJob(job({ payload, tally_response: { altered: 1, fields_not_sent: ['gstin'], fields_not_kept: ['pincode'] } }));
    expect(story.notes).toEqual(['Not sent, because it is not valid in QuickApp: GST number.', 'TallyPrime did not save: PIN code.']);
  });
  it('describes a rename and an unchanged retailer', () => {
    expect(describeSyncJob(job({ payload: { ...payload, previous_name: 'Old Stores' }, tally_response: { altered: 1 } })).summary).toContain('from "Old Stores" to "Demo Stores"');
    expect(describeSyncJob(job({ payload: { ...payload, agreed: true }, tally_response: { agreed: true } })).summary).toContain('nothing had to change');
  });
});

describe('orders and payments', () => {
  const order = {
    voucher_number: 'ORD-1', party_ledger_name: 'Demo Stores', total_amount: 125000.5, discount_amount: 0, date: '2026-12-15', sales_ledger_name: 'Sales',
    items: [{ stock_item_name: 'Tea 250 g', quantity: 4, unit: 'Nos', rate: 50, amount: 200 }],
  };
  it('describes an order with its products', () => {
    const story = describeSyncJob(job({ record_type: 'SALES_VOUCHER', payload: order, tally_response: { created: 1 } }));
    expect(story.summary).toBe('The order of ₹1,25,000.50 from Demo Stores was saved in TallyPrime as a sales entry.');
    expect(value(story, 'Date')).toBe('15 Dec 2026');
    expect(value(story, 'Discount')).toBeUndefined();
    expect(story.items).toEqual([{ name: 'Tea 250 g', quantity: '4 Nos', amount: '₹200.00' }]);
  });
  it('describes a payment, and a date that TallyPrime moved', () => {
    const story = describeSyncJob(job({
      record_type: 'RECEIPT_VOUCHER', payload: { voucher_number: 'R-1', party_ledger_name: 'Demo Stores', amount: 500, date: '2026-12-15', cash_bank_ledger_name: 'Cash' },
      tally_response: { altered: 1, created: 0, original_date: '2026-12-15', date_sent: '2026-12-31' },
    }));
    expect(story.summary).toBe('The payment of ₹500.00 from Demo Stores was updated in TallyPrime as a receipt.');
    expect(value(story, 'Received in')).toBe('Cash');
    expect(story.notes[0]).toContain('did not accept 15 Dec 2026, so the entry is dated 31 Dec 2026');
  });
  it('warns against sending an unconfirmed entry twice', () => {
    const story = describeSyncJob(job({
      record_type: 'SALES_VOUCHER', payload: order, status: 'failed', tally_response: null,
      error_message: 'TallyPrime did not answer in time. The voucher may or may not have been saved: check in TallyPrime before retrying.',
    }));
    expect(story.statusLabel).toBe('Not completed');
    expect(story.help).toContain('Look for entry ORD-1 in TallyPrime first');
    expect(story.help).toContain('entered twice');
  });
});

describe('products', () => {
  it('shows what was sent, and says what was held back or dropped', () => {
    const story = describeSyncJob(job({
      record_type: 'STOCK_ITEM',
      payload: { name: 'Tea', parent_group: 'Beverage', unit: 'kg', alternate_unit: 'Box', alternate_conversion: 5, hsn_code: '90230', gst_rate: 5, standard_price: 333.33, action: 'create' },
      tally_response: { created: 0, altered: 1, new_item: true, stock_item_sent: true, created_stock_group: 'Beverage', created_unit: null, fields_not_sent: ['hsn_code', 'standard_cost'], fields_not_kept: ['gst_rate'], details_checked: true },
    }));
    expect(story.summary).toBe('This product was added to TallyPrime.');
    expect(story.facts).toContainEqual({ label: 'Price', value: '₹333.33 per kg' });
    expect(story.facts).toContainEqual({ label: 'Second unit', value: '1 Box = 5 kg' });
    expect(story.facts.map((fact) => fact.label)).not.toContain('Cost');
    expect(story.notes).toEqual([
      'Also added to TallyPrime, because it was missing: Beverage.',
      'The HSN code "90230" was not sent: it must have 4, 6 or 8 digits. Correct it on the product; it is then sent by itself.',
      'Not sent, because TallyPrime cannot use it for this product: Cost.',
      'TallyPrime did not save: GST rate.',
    ]);
  });
  it('names a renamed product, and one that could not be renamed', () => {
    expect(describeSyncJob(job({ record_type: 'STOCK_ITEM', payload: { name: 'Tea', previous_name: 'Chai' }, tally_response: { altered: 1, stock_item_sent: true } })).summary).toContain('from "Chai" to "Tea"');
    expect(explainFailure('"Chai" was not renamed: TallyPrime already has another stock item called "Tea"').reason).toContain('The product was not renamed');
  });
  it('calls distributors, customers and vendors what they are', () => {
    const title = (party_kind: string, parent_group = 'Sundry Debtors') => describeSyncJob(job({ record_type: 'LEDGER', payload: { name: 'X', parent_group, party_kind }, tally_response: {} })).title;
    expect(title('distributor')).toBe('Distributor: X');
    expect(title('institutional customer')).toBe('Institutional customer: X');
    expect(title('vendor', 'Sundry Creditors')).toBe('Vendor: X');
  });
  it('says that only the unit went', () => {
    const story = describeSyncJob(job({ record_type: 'STOCK_ITEM', payload: { name: 'Tea', unit: 'Nos' }, tally_response: { unit: 'Nos', unit_created: false, stock_item_sent: false } }));
    expect(story.summary).toContain('TallyPrime already has it');
    expect(story.summary).toContain('The product itself is not sent');
  });
});

describe('advice to retry', () => {
  const failed = (record_type: string, payload: Record<string, unknown>, error_message: string) => describeSyncJob(job({ record_type, payload, error_message, status: 'failed', tally_response: null })).help;
  it('says when the settings may leave the record out', () => {
    expect(failed('STOCK_ITEM', { name: 'Tea' }, "Stock Group 'Beverage' does not exist!")).not.toContain('left out');
    expect(failed('SALES_VOUCHER', { items: [{}] }, "Ledger 'Discount' does not exist!")).toContain('Orders that list their products may be left out');
    expect(failed('SALES_VOUCHER', { items: [] }, "Ledger 'Sales' does not exist!")).not.toContain('left out');
    expect(failed('STOCK_ITEM', {}, "Outside this connector's sync scope: stock items are not sent, and this product names no unit")).not.toContain('left out');
  });
});

describe('explainFailure', () => {
  it('says where TallyPrime keeps a reason it did not give', () => {
    expect(explainFailure('TallyPrime reported 0 error(s) and 1 exception(s) without a reason').help).toContain('open Exceptions');
  });
  it('explains what is missing in TallyPrime', () => {
    expect(explainFailure("Ledger 'Discount' does not exist!")).toEqual({ reason: 'TallyPrime has no account (ledger) called "Discount".', help: 'Create it in TallyPrime with exactly this name, then retry.' });
    expect(explainFailure("Stock Group 'Beverage' does not exist!").reason).toBe('TallyPrime has no product group called "Beverage".');
    // Nobody can create a group called Primary, so that must not be the advice.
    expect(explainFailure("Stock Group 'Primary' does not exist!").help).not.toContain('Create it');
  });
  it('does not suggest a retry for what the settings leave out', () => {
    const { reason, help } = explainFailure("Outside this connector's sync scope: orders with a discount are not sent");
    expect(reason).toContain('Orders with a discount');
    expect(help).toContain('Nothing was changed in TallyPrime');
  });
  it('keeps an unknown reason readable and copes with none', () => {
    expect(explainFailure('Something new').reason).toContain('Something new');
    expect(explainFailure(null).reason).toBe('No reason was given.');
  });
});

it('copes with a record type it does not know', () => {
  const story = describeSyncJob(job({ record_type: 'SOMETHING', payload: null, tally_response: null, status: 'processing' }));
  expect(story.statusLabel).toBe('In progress');
  expect(story.title).toBe('Record for TallyPrime');
});
