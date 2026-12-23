import { describe, expect, it } from 'vitest';
import { connectionCheckRows, widgetMethodFor, type ConnectionCheckResult } from './zohoPayments';

describe('checkout tab for the preferred payment method', () => {
  it('opens UPI for every UPI app and cards for both card kinds', () => {
    expect(widgetMethodFor('phonepe')).toBe('upi');
    expect(widgetMethodFor('debit_card')).toBe('card');
    expect(widgetMethodFor('net_banking')).toBe('net_banking');
  });
  it('shows all methods for wallets and when nothing was chosen', () => {
    expect(widgetMethodFor('wallet')).toBeUndefined();
    expect(widgetMethodFor(null)).toBeUndefined();
  });
});

describe('connection check for administrators', () => {
  const secrets = { A: true, B: true };
  const good: ConnectionCheckResult = {
    secrets, api_root: 'https://paymentssandbox.zoho.in/api/v1',
    sign_in: { ok: true, http_status: 200, error: null, scopes: ['ZohoPaySandbox.payments.CREATE', 'ZohoPaySandbox.payments.READ'], scopes_as_required: true },
    api: {
      account_id_is_digits: true,
      own_account: { http_status: 200, zoho_code: 0, zoho_message: 'success', payments_listed: 0 },
      other_account: { http_status: 401, zoho_code: 57, zoho_message: 'not authorised' },
    },
  };
  it('passes every check when Zoho Sandbox accepts the saved credentials', () => {
    expect(connectionCheckRows(good).map((r) => r.pass)).toEqual([true, true, true, true, true]);
  });
  it('fails the sign-in and leaves the later checks untried when Zoho refuses the token', () => {
    const rows = connectionCheckRows({
      ...good, sign_in: { ok: false, http_status: 400, error: 'invalid_code', scopes: [], scopes_as_required: false }, api: null,
    });
    expect(rows.map((r) => r.pass)).toEqual([true, false, null, null, null]);
  });
  it('fails the account check when Zoho refuses the saved account, and names a missing credential', () => {
    const rows = connectionCheckRows({
      ...good, secrets: { A: true, B: false },
      api: { ...good.api!, own_account: { http_status: 401, zoho_code: 57, zoho_message: 'not authorised', payments_listed: null } },
    });
    expect(rows[0]).toMatchObject({ pass: false, detail: 'Missing: B' });
    expect(rows[3].pass).toBe(false);
    expect(rows[4].pass).toBe(false);
  });
  it('fails the account check when another account is accepted too', () => {
    const rows = connectionCheckRows({ ...good, api: { ...good.api!, other_account: { http_status: 200, zoho_code: 0, zoho_message: '' } } });
    expect(rows[4].pass).toBe(false);
  });
});
