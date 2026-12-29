import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { databaseForCaller, type DbOptions, NOT_YOUR_ACCOUNT, ownsOutsideAccounts } from "../_shared/organizationDb.ts";
import { createClient } from 'npm:@supabase/supabase-js@2';
import { buildPullPlan, summarisePlan, type AppProduct, type ZohoItem } from './match.ts';

// Zoho -> App only. Reads the Zoho item list (shared by Zoho Books and Zoho
// Inventory in the same organization) through the Lovable connector gateway.
const GATEWAY_URL = 'https://connector-gateway.lovable.dev/zoho_books';
const LOVABLE_API_KEY = Deno.env.get('LOVABLE_API_KEY');
const ZOHO_BOOKS_API_KEY = Deno.env.get('ZOHO_BOOKS_API_KEY');
const PREFERRED_ORG_ID = Deno.env.get('ZOHO_ORG_ID') ?? null;
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

const MAX_PAGES = 50;

const json = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

class HttpError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}

async function zohoGet(path: string, params: Record<string, string | number> = {}) {
  const url = new URL(`${GATEWAY_URL}${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  const res = await fetch(url.toString(), {
    headers: {
      Authorization: `Bearer ${LOVABLE_API_KEY}`,
      'X-Connection-Api-Key': ZOHO_BOOKS_API_KEY!,
      'Content-Type': 'application/json',
    },
  });
  const raw = await res.text();
  let body: any = raw;
  try { body = JSON.parse(raw); } catch { /* keep text */ }
  if (!res.ok || (typeof body === 'object' && body?.code && body.code !== 0)) {
    console.error(`Zoho GET ${path} failed [${res.status}]: ${raw}`);
    const msg = typeof body === 'object' && body?.message ? String(body.message) : raw;
    throw new HttpError(res.ok ? 502 : res.status, `Zoho: ${msg}`, body);
  }
  return body;
}

async function resolveOrg(): Promise<{ id: string; name: string }> {
  const body = await zohoGet('/organizations');
  const orgs: any[] = body?.organizations ?? [];
  if (!orgs.length) throw new HttpError(400, 'No Zoho organizations are visible to this connection');
  const chosen =
    (PREFERRED_ORG_ID && orgs.find((o) => String(o.organization_id) === String(PREFERRED_ORG_ID))) ||
    orgs.find((o) => o.is_default_org) ||
    orgs[0];
  return { id: String(chosen.organization_id), name: String(chosen.name ?? '') };
}

async function fetchAllItems(orgId: string): Promise<ZohoItem[]> {
  const items: ZohoItem[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const body = await zohoGet('/items', { organization_id: orgId, page, per_page: 200 });
    for (const it of body?.items ?? []) {
      items.push({
        item_id: String(it.item_id),
        name: String(it.name ?? it.item_name ?? ''),
        sku: it.sku || null,
        rate: typeof it.rate === 'number' ? it.rate : Number(it.rate),
        status: it.status ?? null,
        unit: it.unit || null,
      });
    }
    if (!body?.page_context?.has_more_page) break;
  }
  return items;
}

async function fetchAllProducts(db: any): Promise<AppProduct[]> {
  const out: AppProduct[] = [];
  const size = 1000;
  for (let from = 0; ; from += size) {
    const { data, error } = await db
      .from('products')
      .select('id, name, sku, rate, zoho_item_id')
      .order('id')
      .range(from, from + size - 1);
    if (error) throw new HttpError(500, `Could not read products: ${error.message}`);
    out.push(...((data ?? []) as AppProduct[]));
    if (!data || data.length < size) break;
  }
  return out;
}

async function canManage(db: any, userId: string) {
  const checks = await Promise.all([
    db.rpc('user_has_permission', { _user_id: userId, _object: 'zoho_sync', _perm: 'can_edit' }),
    db.rpc('user_has_permission', { _user_id: userId, _object: 'products', _perm: 'can_edit' }),
    db.rpc('has_role', { _user_id: userId, _role: 'admin' }),
    db.rpc('is_system_admin', { _user_id: userId }),
  ]);
  return checks.some((c) => c.data === true);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405);

  try {
    const body = await req.json().catch(() => ({}));
    const mode = body?.mode;
    if (mode !== 'preview' && mode !== 'apply') {
      return json({ error: 'mode must be "preview" or "apply"' }, 400);
    }

    const make = (o?: DbOptions) => createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false }, ...o });
    const db = await databaseForCaller(req, make, corsHeaders);
    if (db instanceof Response) return db;

    const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '');
    if (!token) return json({ error: 'Sign in required' }, 401);
    const { data: userData, error: userErr } = await db.auth.getUser(token);
    if (userErr || !userData?.user) return json({ error: 'Sign in required' }, 401);
    const userId = userData.user.id;
    if (!(await canManage(db, userId))) return json({ error: 'You do not have permission to pull products from Zoho' }, 403);
    if (!(await ownsOutsideAccounts(make, db))) return json({ error: NOT_YOUR_ACCOUNT }, 403);

    if (!LOVABLE_API_KEY || !ZOHO_BOOKS_API_KEY) {
      return json({ error: 'Zoho connection is not linked to this project' }, 500);
    }

    const org = await resolveOrg();
    const [items, products] = await Promise.all([fetchAllItems(org.id), fetchAllProducts(db)]);
    const rows = buildPullPlan(items, products);
    const summary = summarisePlan(rows);

    if (mode === 'preview') {
      return json({ ok: true, mode, organization: org, summary, rows });
    }

    // Apply: plan is recomputed server-side above; client input is never trusted.
    const toApply = rows.filter((r) => r.action === 'update' || r.action === 'link');
    const now = new Date().toISOString();
    let applied = 0;
    const failures: { product_id: string; error: string }[] = [];

    for (const r of toApply) {
      const patch: Record<string, unknown> = {
        zoho_item_id: r.zoho_item_id,
        zoho_sync_status: 'synced',
        zoho_sync_error: null,
        zoho_synced_at: now,
      };
      if (r.new_rate !== null) patch.rate = r.new_rate;

      const { error } = await db.from('products').update(patch).eq('id', r.product_id!);
      await db.from('zoho_sync_log').insert({
        entity_type: 'item',
        record_id: r.product_id,
        action: r.action === 'update' ? 'pull_update' : 'pull_link',
        error_message: error?.message ?? null,
        request_payload: { zoho_item_id: r.zoho_item_id, match: r.match, old_rate: r.current_rate, new_rate: r.new_rate },
        synced_by: userId,
      });
      if (error) failures.push({ product_id: r.product_id!, error: error.message });
      else applied += 1;
    }

    return json({ ok: true, mode, organization: org, summary, applied, failed: failures.length, failures });
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message, details: err.details ?? null }, err.status);
    const message = err instanceof Error ? err.message : String(err);
    console.error('zoho-pull-items failed:', message);
    return json({ error: message }, 500);
  }
});
