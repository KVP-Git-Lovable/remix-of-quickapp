// Google Ads: read-only data for the dashboard, campaign list and details, ad groups, ads and reports.
// Callable by system admins and by profiles that were given the read-only permission comm_gads_view.
// Nothing here can change anything in Google Ads. The Google account is read from google_ads_settings, never from the request.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { databaseForCaller, type DbOptions, NOT_YOUR_ACCOUNT, ownsOutsideAccounts } from "../_shared/organizationDb.ts";
import { authenticate } from "../_shared/google-ads-auth.ts";
import { createGateway, readGatewayKeys } from "../_shared/google-ads-gateway.ts";
import { handleReports, loadLoginCustomerId } from "../_shared/google-ads-core.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  if (req.method !== 'POST') return json({ ok: false, message: 'Use POST' }, 405);
  try {
    const make = (o?: DbOptions) => createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, o);
    const db = await databaseForCaller(req, make, corsHeaders);
    if (db instanceof Response) return db;
    const auth = await authenticate(db, req.headers.get('Authorization'));
    if (!auth.ok) return json({ ok: false, message: auth.message }, auth.status);
    if (!(await ownsOutsideAccounts(make, db))) return json({ ok: false, code: 'forbidden', message: NOT_YOUR_ACCOUNT }, 403);

    const body = await req.json().catch(() => ({}));
    const { keys, missing } = readGatewayKeys(Deno.env);
    const out = await handleReports({ db, gateway: keys ? createGateway(keys, { loginCustomerId: await loadLoginCustomerId(db) }) : null, missingSecrets: missing, caller: auth.caller }, body);
    return json(out.body, out.status);
  } catch (e) {
    console.error('google-ads-reports error:', (e as Error).message);
    return json({ ok: false, code: 'server_error', message: 'Something went wrong while reading Google Ads data.' }, 500);
  }
});
