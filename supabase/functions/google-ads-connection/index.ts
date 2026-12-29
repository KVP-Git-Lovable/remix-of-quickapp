// Google Ads connector check (read-only, system admins only).
//
// One action, "check": confirms that the existing Lovable Google Ads connector can return the real
// Google Ads account details. It
//   - checks that the two required secrets are present (names only; values are never read out or returned),
//   - lists the accessible Google Ads customers,
//   - reads each one's name, currency, timezone, manager flag and status with a read-only query.
// It never creates, changes, pauses or enables anything, writes nothing to the database, and returns no keys.
// The customer ID is never taken from the request.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { databaseForCaller, type DbOptions, NOT_YOUR_ACCOUNT, ownsOutsideAccounts } from "../_shared/organizationDb.ts";

const GATEWAY = 'https://connector-gateway.lovable.dev/google_ads';
const API_VERSION = 'v25';
const MAX_CUSTOMERS = 5;
const TIMEOUT_MS = 15000;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

// Only these two read-only calls can ever be sent to the gateway.
const LIST_PATH = /^(?:\/v\d+)?\/customers:listAccessibleCustomers$/;
const SEARCH_PATH = /^(?:\/v\d+)?\/customers\/\d{6,12}\/googleAds:search$/;

interface Attempt {
  step: 'list_accessible_customers' | 'read_customer';
  path: string;
  http_status: number | null;
  ok: boolean;
  error?: string;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405);

  try {
    // ── who is calling: must be a logged-in system admin, checked here and not only in the UI ──
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const make = (o?: DbOptions) => createClient(supabaseUrl, serviceKey, o);
    const db = await databaseForCaller(req, make, corsHeaders);
    if (db instanceof Response) return db;

    const authHeader = req.headers.get('Authorization');
    if (!authHeader) return json({ error: 'Missing authorization' }, 401);
    const { data: { user }, error: authError } = await db.auth.getUser(authHeader.replace('Bearer ', ''));
    if (authError || !user) return json({ error: 'Unauthorized' }, 401);

    const { data: isAdmin, error: adminError } = await db.rpc('is_system_admin', { _user_id: user.id });
    if (adminError || !isAdmin) return json({ error: 'Only a system administrator can check the Google Ads connection' }, 403);

    if (!(await ownsOutsideAccounts(make, db))) return json({ error: NOT_YOUR_ACCOUNT }, 403);

    const body = await req.json().catch(() => ({}));
    if (body?.action !== 'check') return json({ error: 'Unknown action' }, 400);

    // ── secrets: presence only ──
    const lovableKey = Deno.env.get('LOVABLE_API_KEY') || '';
    const adsKey = Deno.env.get('GOOGLE_ADS_API_KEY') || '';
    const secrets = { LOVABLE_API_KEY: lovableKey.length > 0, GOOGLE_ADS_API_KEY: adsKey.length > 0 };
    const blockers: string[] = [];
    if (!secrets.LOVABLE_API_KEY) blockers.push('The secret LOVABLE_API_KEY is not set for this project.');
    if (!secrets.GOOGLE_ADS_API_KEY) blockers.push('The secret GOOGLE_ADS_API_KEY is not set for this project (the Google Ads connection may not be linked to it).');

    const result: Record<string, unknown> = {
      ok: false,
      checked_at: new Date().toISOString(),
      api_version_tried: API_VERSION,
      secrets,
      attempts: [] as Attempt[],
      accessible_customer_count: 0,
      accounts: [] as unknown[],
      blockers,
    };
    if (blockers.length > 0) {
      console.log('google-ads-check: stopped, secrets missing', JSON.stringify(secrets));
      return json(result);
    }

    // Anything the gateway says back is shortened, and the two secret values are removed if they ever appear in it.
    const clean = (text: string): string => {
      let out = text;
      for (const secret of [lovableKey, adsKey]) if (secret) out = out.split(secret).join('[removed]');
      return out.replace(/\s+/g, ' ').slice(0, 600);
    };

    const attempts = result.attempts as Attempt[];
    const call = async (step: Attempt['step'], path: string, init: { method: 'GET' | 'POST'; body?: unknown }) => {
      const allowed = step === 'list_accessible_customers' ? LIST_PATH.test(path) && init.method === 'GET' : SEARCH_PATH.test(path) && init.method === 'POST';
      if (!allowed) throw new Error('Blocked: only the two read-only checks are allowed');
      const attempt: Attempt = { step, path, http_status: null, ok: false };
      attempts.push(attempt);
      let data: any = null;
      try {
        const res = await fetch(`${GATEWAY}${path}`, {
          method: init.method,
          headers: {
            'Authorization': `Bearer ${lovableKey}`,
            'X-Connection-Api-Key': adsKey,
            'Content-Type': 'application/json',
          },
          body: init.body ? JSON.stringify(init.body) : undefined,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        attempt.http_status = res.status;
        attempt.ok = res.ok;
        const text = await res.text();
        try { data = JSON.parse(text); } catch { /* not JSON */ }
        if (!res.ok) attempt.error = clean(text);
      } catch (e) {
        attempt.error = clean(`Request failed: ${(e as Error).message}`);
      }
      return data;
    };

    // ── call 1: which Google Ads customers can the connection reach? (version in the path, then without) ──
    let basePrefix = `/${API_VERSION}`;
    let listData = await call('list_accessible_customers', `${basePrefix}/customers:listAccessibleCustomers`, { method: 'GET' });
    if (!attempts[attempts.length - 1].ok) {
      basePrefix = '';
      listData = await call('list_accessible_customers', `/customers:listAccessibleCustomers`, { method: 'GET' });
    }
    if (!attempts[attempts.length - 1].ok) {
      blockers.push('The gateway did not return the accessible Google Ads accounts. See "attempts" for the exact status and message of each try.');
      console.log('google-ads-check: list failed', JSON.stringify(attempts.map(a => [a.path, a.http_status])));
      return json(result);
    }
    result.working_path_prefix = basePrefix || '(no version)';

    const names: string[] = Array.isArray(listData?.resourceNames) ? listData.resourceNames : [];
    result.accessible_customer_count = names.length;
    if (names.length === 0) blockers.push('The connection is valid but no Google Ads accounts are accessible.');

    // ── call 2: read-only account details for each (first few only) ──
    const accounts = result.accounts as Record<string, unknown>[];
    for (const resourceName of names.slice(0, MAX_CUSTOMERS)) {
      const id = String(resourceName).replace(/^customers\//, '');
      if (!/^\d{6,12}$/.test(id)) continue;
      const data = await call('read_customer', `${basePrefix}/customers/${id}/googleAds:search`, {
        method: 'POST',
        body: {
          query: 'SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.time_zone, customer.manager, customer.status FROM customer LIMIT 1',
          pageSize: 1,
        },
      });
      const attempt = attempts[attempts.length - 1];
      const c = data?.results?.[0]?.customer;
      accounts.push({
        customer_id: id,
        read_ok: attempt.ok && !!c,
        descriptive_name: c?.descriptiveName ?? null,
        currency_code: c?.currencyCode ?? null,
        time_zone: c?.timeZone ?? null,
        manager_account: c?.manager ?? null,
        status: c?.status ?? null,
        error: attempt.ok ? undefined : attempt.error,
      });
      if (!attempt.ok) blockers.push(`Reading account ${id} failed (HTTP ${attempt.http_status}). See "attempts".`);
    }
    if (names.length > MAX_CUSTOMERS) result.note = `Only the first ${MAX_CUSTOMERS} of ${names.length} accounts were read.`;

    result.ok = blockers.length === 0 && accounts.length > 0 && accounts.every(a => a.read_ok);
    // Log a short summary only: no keys, and customer IDs are shortened.
    console.log('google-ads-check:', JSON.stringify({
      ok: result.ok,
      prefix: result.working_path_prefix,
      accessible: names.length,
      accounts: accounts.map(a => ({ id: `…${String(a.customer_id).slice(-4)}`, read_ok: a.read_ok, currency: a.currency_code, tz: a.time_zone, manager: a.manager_account })),
      statuses: attempts.map(a => a.http_status),
    }));
    return json(result);
  } catch (e) {
    console.error('google-ads-check error:', (e as Error).message);
    return json({ ok: false, error: 'The check could not be completed' }, 500);
  }
});
