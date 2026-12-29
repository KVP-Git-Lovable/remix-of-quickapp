import { describe, expect, it } from 'vitest';
import { argsToQuery, decide, isBackendRequest, READ_ONLY_SERVER_FUNCTIONS } from './rules';

const BACKEND = 'https://abcdefghijklmnopqrst.supabase.co';
const verdict = (method: string, path: string) => decide(method, new URL(`${BACKEND}${path}`));
const held = (method: string, path: string) => verdict(method, path).action === 'hold';
const passes = (method: string, path: string) => verdict(method, path).action === 'pass';

describe('which requests are the backend\'s', () => {
  it('knows every Supabase project, whatever its address', () => {
    expect(isBackendRequest(new URL(`${BACKEND}/rest/v1/retailers`))).toBe(true);
    expect(isBackendRequest(new URL('https://another-project.supabase.co/anything'))).toBe(true);
    expect(isBackendRequest(new URL('https://abc.functions.supabase.co/send-mail'))).toBe(true);
    expect(isBackendRequest(new URL('wss://abcdefghijklmnopqrst.supabase.co/realtime/v1/websocket'))).toBe(false);
  });

  it('knows a backend behind another host by its paths, or by name', () => {
    expect(isBackendRequest(new URL('https://api.example.com/rest/v1/orders'))).toBe(true);
    expect(isBackendRequest(new URL('https://api.example.com/functions/v1/send-mail'))).toBe(true);
    expect(isBackendRequest(new URL('https://data.example.com/v2/items'), ['data.example.com'])).toBe(true);
  });

  it('knows the backend when its address is written in an unusual way', () => {
    // A full host name may end with a dot, and a path may be written in codes.
    expect(isBackendRequest(new URL('https://abcdefghijklmnopqrst.supabase.co./rest/v1/retailers'))).toBe(true);
    expect(isBackendRequest(new URL('https://ABCDEFGHIJKLMNOPQRST.SUPABASE.CO/rest/v1/retailers'))).toBe(true);
    expect(isBackendRequest(new URL('https://api.example.com/%72est/v1/retailers'))).toBe(true);
    expect(isBackendRequest(new URL('https://api.example.com//rest/v1/retailers'))).toBe(true);
    expect(isBackendRequest(new URL('https://data.example.com./v2/items'), ['data.example.com'])).toBe(true);
  });

  it('holds back a change whose address is written in an unusual way', () => {
    for (const address of [
      'https://abcdefghijklmnopqrst.supabase.co./rest/v1/retailers',
      'https://abcdefghijklmnopqrst.supabase.co./%72est/v1/retailers',
      'https://api.example.com/%72est/v1/retailers',
      'https://api.example.com//rest/v1/retailers',
      'https://abcdefghijklmnopqrst.supabase.co/rest/v1/%72pc/tally_send_existing',
    ]) {
      const url = new URL(address);
      expect(isBackendRequest(url)).toBe(true);
      expect(['hold', 'read-function']).toContain(decide('POST', url).action);
      expect(decide('DELETE', url).action).toBe('hold');
    }
  });

  it('leaves everything else alone', () => {
    expect(isBackendRequest(new URL('http://localhost:8080/src/main.tsx'))).toBe(false);
    expect(isBackendRequest(new URL('https://nominatim.openstreetmap.org/reverse?format=json'))).toBe(false);
    expect(isBackendRequest(new URL('https://example.com/restaurant/v1'))).toBe(false);
    expect(isBackendRequest(new URL('data:text/plain,hello'))).toBe(false);
    expect(isBackendRequest(new URL('blob:http://localhost:8080/1234'))).toBe(false);
  });
});

describe('tables', () => {
  it('lets reads through', () => {
    expect(passes('GET', '/rest/v1/retailers?select=*&id=eq.1')).toBe(true);
    expect(passes('HEAD', '/rest/v1/orders?select=id')).toBe(true);
    expect(passes('get', '/rest/v1/orders')).toBe(true);
  });

  it('holds back every change, and says which', () => {
    expect(verdict('POST', '/rest/v1/retailers')).toEqual({ action: 'hold', area: 'table', what: 'add to retailers' });
    expect(verdict('PATCH', '/rest/v1/orders?id=eq.7')).toEqual({ action: 'hold', area: 'table', what: 'change in orders' });
    expect(verdict('DELETE', '/rest/v1/beats?id=eq.7')).toEqual({ action: 'hold', area: 'table', what: 'remove from beats' });
    expect(verdict('PUT', '/rest/v1/products?id=eq.7')).toEqual({ action: 'hold', area: 'table', what: 'replace in products' });
  });

  // A write to one of these makes a database trigger queue a job for TallyPrime.
  it.each([
    'retailers', 'orders', 'retailer_payment_collections', 'products', 'product_variants',
    'distributors', 'inst_accounts', 'vendors', 'tally_sync_queue', 'tally_agents', 'tally_entity_mappings',
  ])('holds back every change to %s, which feeds Tally', (table) => {
    for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
      expect(held(method, `/rest/v1/${table}`)).toBe(true);
    }
  });

  it('holds back changes to the qa_ tables too: they are in the same database', () => {
    expect(held('POST', '/rest/v1/qa_retailers')).toBe(true);
    expect(held('DELETE', '/rest/v1/qa_orders?id=eq.1')).toBe(true);
  });

  it('holds back a method it does not know', () => {
    expect(held('OPTIONS', '/rest/v1/retailers')).toBe(true);
    expect(held('MERGE', '/rest/v1/retailers')).toBe(true);
  });
});

describe('database functions', () => {
  it('turns a call into a read, where the database refuses any write', () => {
    expect(verdict('POST', '/rest/v1/rpc/tally_enqueue_manual_command')).toEqual({
      action: 'read-function', fn: 'tally_enqueue_manual_command',
    });
    expect(verdict('POST', '/rest/v1/rpc/get_retailer_rocr_30d')).toEqual({
      action: 'read-function', fn: 'get_retailer_rocr_30d',
    });
  });

  it('lets a call through that is a read already', () => {
    expect(passes('GET', '/rest/v1/rpc/get_dashboard?p_days=7')).toBe(true);
    expect(passes('HEAD', '/rest/v1/rpc/get_dashboard')).toBe(true);
  });

  it('holds back any other way of calling one', () => {
    expect(held('PATCH', '/rest/v1/rpc/tally_send_existing')).toBe(true);
    expect(held('DELETE', '/rest/v1/rpc/tally_send_existing')).toBe(true);
    expect(held('POST', '/rest/v1/rpc/')).toBe(true);
  });
});

describe('server functions', () => {
  it('has no exception yet', () => {
    expect(READ_ONLY_SERVER_FUNCTIONS.size).toBe(0);
  });

  it.each(['GET', 'POST', 'PUT', 'DELETE'])('holds back every call, also with %s', (method) => {
    expect(verdict(method, '/functions/v1/send-order-confirmation-whatsapp')).toEqual({
      action: 'hold', area: 'server function', what: 'send-order-confirmation-whatsapp',
    });
    expect(held(method, '/functions/v1/tally-agent-pair')).toBe(true);
    expect(held(method, '/functions/v1/retailer-visit-insight/extra/path')).toBe(true);
  });

  it('holds back a call through the functions\' own address', () => {
    expect(decide('POST', new URL('https://abcdefghijklmnopqrst.functions.supabase.co/zoho-sync-customers')))
      .toEqual({ action: 'hold', area: 'server function', what: 'zoho-sync-customers' });
  });
});

describe('files', () => {
  it('lets downloads, lists and signed links through', () => {
    expect(passes('GET', '/storage/v1/object/public/product-images/a.png')).toBe(true);
    expect(passes('GET', '/storage/v1/object/authenticated/invoices/1.pdf')).toBe(true);
    expect(passes('HEAD', '/storage/v1/object/invoices/1.pdf')).toBe(true);
    expect(passes('POST', '/storage/v1/object/sign/tally-connector/QuickApp-Tally-Connector-Setup-0.7.0.exe')).toBe(true);
    expect(passes('POST', '/storage/v1/object/sign/employee-photos')).toBe(true);
    expect(passes('POST', '/storage/v1/object/list/tally-connector')).toBe(true);
    expect(passes('POST', '/storage/v1/object/list-v2/tally-connector')).toBe(true);
  });

  // The storage server takes "list" and "list-v2" for what they are only when
  // exactly one name follows. With more, it is an upload into a folder that
  // happens to be called "list".
  it('holds back an upload into a folder called list or list-v2', () => {
    expect(verdict('POST', '/storage/v1/object/list/a/b.jpg'))
      .toEqual({ action: 'hold', area: 'file', what: 'upload to object/list' });
    expect(held('POST', '/storage/v1/object/list-v2/a/b.jpg')).toBe(true);
    expect(held('POST', '/storage/v1/object/list/a/b/c.jpg')).toBe(true);
    expect(held('PUT', '/storage/v1/object/list/a')).toBe(true);
    expect(held('DELETE', '/storage/v1/object/list/a')).toBe(true);
  });

  it('holds back a list or signed link whose address is not written the plain way', () => {
    expect(held('POST', '/storage/v1/object/list')).toBe(true);
    expect(held('POST', '/storage/v1/object/list/')).toBe(true);
    expect(held('POST', '/storage/v1/object/sign')).toBe(true);
    expect(held('POST', '/storage/v1/object//list/tally-connector')).toBe(true);
    expect(held('POST', '/storage/v1/object/list//tally-connector')).toBe(true);
    expect(held('POST', '/storage/v1/object/%6Cist/tally-connector')).toBe(true);
    expect(held('POST', '/storage/v1/object/%73ign/invoices/1.pdf')).toBe(true);
    expect(held('POST', '/storage/v1/%6Fbject/sign/invoices/1.pdf')).toBe(true);
    expect(held('POST', '/storage/v1//object/sign/invoices/1.pdf')).toBe(true);
  });

  it('holds back uploads, replacements, moves and deletions', () => {
    expect(verdict('POST', '/storage/v1/object/retailer-photos/shop.jpg'))
      .toEqual({ action: 'hold', area: 'file', what: 'upload to folder retailer-photos' });
    expect(verdict('PUT', '/storage/v1/object/retailer-photos/shop.jpg'))
      .toEqual({ action: 'hold', area: 'file', what: 'replace in folder retailer-photos' });
    expect(verdict('DELETE', '/storage/v1/object/pm-attachments'))
      .toEqual({ action: 'hold', area: 'file', what: 'remove from folder pm-attachments' });
    expect(held('POST', '/storage/v1/object/move')).toBe(true);
    expect(held('POST', '/storage/v1/object/copy')).toBe(true);
    expect(held('POST', '/storage/v1/object/upload/sign/invoices/1.pdf')).toBe(true);
    expect(held('PUT', '/storage/v1/object/upload/sign/invoices/1.pdf?token=x')).toBe(true);
    expect(held('POST', '/storage/v1/upload/resumable')).toBe(true);
    expect(held('PATCH', '/storage/v1/upload/resumable/abc')).toBe(true);
    expect(held('POST', '/storage/v1/bucket')).toBe(true);
    expect(held('DELETE', '/storage/v1/bucket/invoices')).toBe(true);
    expect(held('PUT', '/storage/v1/object/sign/invoices/1.pdf')).toBe(true);
  });
});

describe('accounts', () => {
  it('lets a person sign in, stay signed in and sign out', () => {
    expect(passes('POST', '/auth/v1/token?grant_type=password')).toBe(true);
    expect(passes('POST', '/auth/v1/token?grant_type=refresh_token')).toBe(true);
    expect(passes('GET', '/auth/v1/user')).toBe(true);
    expect(passes('GET', '/auth/v1/settings')).toBe(true);
    expect(passes('POST', '/auth/v1/logout?scope=local')).toBe(true);
    expect(passes('GET', '/auth/v1/.well-known/jwks.json')).toBe(true);
    expect(passes('GET', '/auth/v1/.well-known/openid-configuration')).toBe(true);
  });

  // Without "local" the server ends every session of the account: a test
  // signed in as a real person would sign that person out on all their devices.
  it('holds back a sign-out that reaches other devices', () => {
    expect(verdict('POST', '/auth/v1/logout'))
      .toEqual({ action: 'hold', area: 'account', what: 'sign-out on every device' });
    expect(held('POST', '/auth/v1/logout?scope=global')).toBe(true);
    expect(held('POST', '/auth/v1/logout?scope=others')).toBe(true);
    expect(held('POST', '/auth/v1/logout?scope=local&scope=global')).toBe(true);
    expect(held('POST', '/auth/v1/logout?scope=LOCAL')).toBe(true);
    expect(held('GET', '/auth/v1/logout?scope=local')).toBe(true);
  });

  it('lets only the two known key lookups through, not everything that starts like them', () => {
    expect(held('GET', '/auth/v1/.well-known/..%2Fverify')).toBe(true);
    expect(held('GET', '/auth/v1/.well-known/')).toBe(true);
    expect(held('GET', '/auth/v1/.well-known/jwks.json/extra')).toBe(true);
    expect(held('POST', '/auth/v1/.well-known/jwks.json')).toBe(true);
    expect(held('GET', '/auth/v1/%75ser')).toBe(true);
  });

  it('holds back everything that creates or changes an account or sends a message', () => {
    expect(verdict('POST', '/auth/v1/signup')).toEqual({ action: 'hold', area: 'account', what: 'new account' });
    expect(verdict('PUT', '/auth/v1/user'))
      .toEqual({ action: 'hold', area: 'account', what: 'change of password or account details' });
    expect(verdict('POST', '/auth/v1/recover'))
      .toEqual({ action: 'hold', area: 'account', what: 'password reset message' });
    for (const path of ['/otp', '/magiclink', '/verify', '/invite', '/resend', '/admin/users', '/factors', '/sso']) {
      expect(held('POST', `/auth/v1${path}`)).toBe(true);
    }
    // These change something although they are sent as a read.
    expect(held('GET', '/auth/v1/verify?token=abc&type=signup')).toBe(true);
    expect(held('GET', '/auth/v1/reauthenticate')).toBe(true);
    expect(held('GET', '/auth/v1/admin/users')).toBe(true);
  });

  it('holds back a sign-in of a kind it does not know', () => {
    expect(held('POST', '/auth/v1/token?grant_type=pkce')).toBe(true);
    expect(held('POST', '/auth/v1/token?grant_type=id_token')).toBe(true);
    expect(held('POST', '/auth/v1/token')).toBe(true);
    expect(held('POST', '/auth/v1/token?grant_type=password&grant_type=id_token')).toBe(true);
    expect(held('POST', '/auth/v1/%74oken?grant_type=password')).toBe(true);
    expect(held('GET', '/auth/v1/token?grant_type=password')).toBe(true);
  });
});

describe('everything else on the backend', () => {
  it('lets only reads through to live updates and GraphQL', () => {
    expect(passes('GET', '/realtime/v1/api/ping')).toBe(true);
    expect(held('POST', '/realtime/v1/api/broadcast')).toBe(true);
    expect(passes('GET', '/graphql/v1')).toBe(true);
    expect(held('POST', '/graphql/v1')).toBe(true);
  });

  it('holds back a path it does not know, even as a read', () => {
    expect(held('GET', '/something/new')).toBe(true);
    expect(held('POST', '/')).toBe(true);
  });
});

describe('writing the values of a function call into a read', () => {
  it('writes text, numbers and yes/no as they are', () => {
    expect(argsToQuery({ p_name: 'Sharma Stores', p_days: 30, p_active: false, p_ratio: 0.5 })).toEqual({
      ok: true,
      pairs: [['p_name', 'Sharma Stores'], ['p_days', '30'], ['p_active', 'false'], ['p_ratio', '0.5']],
      leftOut: [],
      lists: [],
    });
  });

  it('takes a call without values', () => {
    const none = { ok: true, pairs: [], leftOut: [], lists: [] };
    expect(argsToQuery({})).toEqual(none);
    expect(argsToQuery(undefined)).toEqual(none);
    expect(argsToQuery(null)).toEqual(none);
  });

  it('leaves an empty value out and names it', () => {
    expect(argsToQuery({ p_from: '2026-12-01', p_user_id: null, p_skip: undefined })).toEqual({
      ok: true, pairs: [['p_from', '2026-12-01']], leftOut: ['p_user_id'], lists: [],
    });
  });

  const lists = { p_ids: ['a-1', 'b "2"', 'c\\3', null], p_counts: [1, 2, 3], p_none: [] };

  it('writes a list as JSON, which is what the function gets in a normal call', () => {
    expect(argsToQuery(lists)).toEqual({
      ok: true,
      pairs: [['p_ids', '["a-1","b \\"2\\"","c\\\\3",null]'], ['p_counts', '[1,2,3]'], ['p_none', '[]']],
      leftOut: [],
      lists: [
        { name: 'p_ids', json: '["a-1","b \\"2\\"","c\\\\3",null]' },
        { name: 'p_counts', json: '[1,2,3]' },
        { name: 'p_none', json: '[]' },
      ],
    });
  });

  it('writes only the named lists the way the database does', () => {
    expect(argsToQuery(lists, new Set(['p_ids', 'p_none']))).toMatchObject({
      ok: true,
      pairs: [['p_ids', '{"a-1","b \\"2\\"","c\\\\3",NULL}'], ['p_counts', '[1,2,3]'], ['p_none', '{}']],
    });
    expect(argsToQuery(lists, new Set(['p_counts']))).toMatchObject({
      pairs: [['p_ids', '["a-1","b \\"2\\"","c\\\\3",null]'], ['p_counts', '{1,2,3}'], ['p_none', '[]']],
    });
  });

  // An empty list written the database's way, {}, is also a JSON object. A
  // function that takes JSON must never get that for an empty list.
  it('never writes an empty list as {} unless it was told to', () => {
    expect(argsToQuery({ p_items: [] })).toMatchObject({ pairs: [['p_items', '[]']] });
  });

  it('writes an object, and a list of objects, as JSON', () => {
    expect(argsToQuery({ p_filters: { state: 'Karnataka', beats: [1, 2] }, p_rows: [{ id: 1 }] }, new Set(['p_rows']))).toEqual({
      ok: true,
      pairs: [['p_filters', '{"state":"Karnataka","beats":[1,2]}'], ['p_rows', '[{"id":1}]']],
      leftOut: [],
      lists: [],
    });
  });

  it('refuses what would mean something else as a read', () => {
    expect(argsToQuery({ p_search: 'eq.5' })).toMatchObject({ ok: false });
    expect(argsToQuery({ p_search: 'not.in.(1,2)' })).toMatchObject({ ok: false });
    expect(argsToQuery({ p_search: 'is.null' })).toMatchObject({ ok: false });
    expect(argsToQuery({ p_search: 'fts(english).cola' })).toMatchObject({ ok: false });
    // A name such as "Sr. Kumar" in lower case: "sr." is one of the filter words.
    expect(argsToQuery({ p_search: 'sr.kumar@example.test' })).toMatchObject({ ok: false });
    expect(argsToQuery({ limit: 10 })).toMatchObject({ ok: false });
    expect(argsToQuery({ select: 'name' })).toMatchObject({ ok: false });
    expect(argsToQuery(['a', 'b'])).toMatchObject({ ok: false });
    expect(argsToQuery('text')).toMatchObject({ ok: false });
  });

  it('keeps ordinary text that only looks a little like a filter', () => {
    for (const text of ['eq', 'isolated', 'in stock', 'like new', 'is', 'eqx.5', 'Mr. Rao', '12.50', 'Sr. Kumar']) {
      expect(argsToQuery({ p_search: text })).toMatchObject({ ok: true, pairs: [['p_search', text]] });
    }
  });
});
