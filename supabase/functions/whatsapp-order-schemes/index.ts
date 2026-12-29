// Called by the webhook-whatsapp function (with the service-role key) to price a WhatsApp order with schemes.
// Request:  { retailerId, items: [{ product_id, variant_id, product_name, quantity, rate, unit }] }
// Response: the quote from quote.ts (subtotal, discount, total, applied schemes, free items, notes).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { databaseForRow, type DbOptions } from "../_shared/organizationDb.ts";
import { computeQuote, type QuoteInputItem } from "./quote.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

  // Only the bot (service role) may ask for a quote.
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  const bearer = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!serviceKey || bearer !== serviceKey) return json({ error: 'Not allowed' }, 401);

  try {
    const body = await req.json();
    const retailerId = String(body?.retailerId || '');
    const items: QuoteInputItem[] = (Array.isArray(body?.items) ? body.items : [])
      .map((i: any) => ({
        product_id: String(i.product_id || ''), variant_id: i.variant_id ?? null, product_name: String(i.product_name || ''),
        quantity: Number(i.quantity), rate: Number(i.rate), unit: String(i.unit || ''),
      }))
      .filter((i: QuoteInputItem) => i.product_id && i.quantity > 0 && Number.isFinite(i.rate) && i.rate >= 0);
    if (!retailerId || items.length === 0) return json({ error: 'retailerId and items are required' }, 400);

    const supabase = await databaseForRow((o?: DbOptions) => createClient(Deno.env.get('SUPABASE_URL')!, serviceKey, o), 'retailers', retailerId);
    if (!supabase) return json({ error: 'Retailer not found' }, 404);
    return json({ ok: true, quote: await computeQuote(supabase, retailerId, items) });
  } catch (e) {
    console.error('Order scheme quote error:', (e as any)?.message || e);
    return json({ error: 'Could not work out schemes' }, 500);
  }
});
