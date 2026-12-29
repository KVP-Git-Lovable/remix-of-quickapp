import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";
import { databaseForRow, type DbOptions } from "../_shared/organizationDb.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version',
};

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    console.log('📨 Edge function invoked: send-order-confirmation-whatsapp');
    const { orderId, retailerId, pass } = await req.json();
    console.log('Request payload:', { orderId, retailerId });
    if (!orderId || !retailerId) {
      throw new Error('orderId and retailerId are required');
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = await databaseForRow((o?: DbOptions) => createClient(supabaseUrl, supabaseKey, o), 'retailers', retailerId);
    if (!supabase) throw new Error('Failed to fetch retailer: not found');

    // Asked by our own server (the WhatsApp ordering), or by a shop that is logged in to the portal.
    if (req.headers.get('Authorization') !== `Bearer ${supabaseKey}`) {
      const { data: opened } = await supabase.rpc('portal_read_pass', { p_pass: String(pass ?? '') });
      if (opened?.shop_id !== retailerId || !opened.may_change) {
        return new Response(JSON.stringify({ ok: false, error: 'Please log in again.' }), {
          status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
    }

    // Fetch the retailer — name goes into the message, phone drives both the
    // whatsapp_sessions lookup and the Twilio "To" number.
    const { data: retailer, error: rErr } = await supabase
      .from('retailers')
      .select('name, phone')
      .eq('id', retailerId)
      .single();

    if (rErr || !retailer) {
      throw new Error(`Failed to fetch retailer: ${rErr?.message ?? 'not found'}`);
    }
    if (!retailer.phone) {
      throw new Error('Retailer has no phone number');
    }

    // whatsapp_sessions rows store numbers as "whatsapp:+91XXXXXXXXXX" but
    // retailer phones vary in format — match on every plausible variant.
    const digits = String(retailer.phone).replace(/\D/g, '');
    const last10 = digits.slice(-10);
    const e164 = `+91${last10}`;
    const variants = [...new Set([
      `whatsapp:${e164}`,
      e164,
      `91${last10}`,
      last10,
      String(retailer.phone).trim(),
    ])];

    // Check whatsapp_sessions for an active session within 24 hours
    const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data: session, error: sErr } = await supabase
      .from('whatsapp_sessions')
      .select('last_active_at, phone_number')
      .in('phone_number', variants)
      .gte('last_active_at', twentyFourHoursAgo)
      .order('last_active_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (sErr) {
      console.error('Session lookup error:', sErr.message);
    }

    const hasActiveSession = !!session;
    if (!hasActiveSession) {
      console.log(`ℹ️ No active 24h session for variants: ${variants.join(', ')} — will send approved template fallback`);
    } else {
      console.log(`✅ Active session found: phone=${session.phone_number}, last_active=${session.last_active_at}`);
    }

    // Fetch order items
    const { data: items, error: iErr } = await supabase
      .from('order_items')
      .select('product_name, quantity, rate, total, unit')
      .eq('order_id', orderId);

    if (iErr) throw new Error(`Failed to fetch order items: ${iErr.message}`);

    // Fetch order total
    const { data: order, error: oErr } = await supabase
      .from('orders')
      .select('total_amount, subtotal, discount_amount, order_date, created_at')
      .eq('id', orderId)
      .eq('retailer_id', retailerId)
      .single();

    if (oErr) throw new Error(`Failed to fetch order: ${oErr.message}`);

    const totalAmount = order.total_amount ?? 0;

    // Build WhatsApp message (same look as the order summary the bot sends: ₹31,377.20, 20 Nov 2026, labelled lines)
    const money = (n: number | string) => `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const itemLines = (items || []).map((item, idx) => {
      const qty = `${Number(item.quantity)}${item.unit ? ` ${item.unit}` : ''}`;
      if (Number(item.rate) === 0) return `${idx + 1}. ${item.product_name} × ${qty} — Free`;
      return `${idx + 1}. ${item.product_name} × ${qty} @ ${money(item.rate)} = ${money(Number(item.quantity) * Number(item.rate))}`;
    }).join('\n');

    const shortId = orderId.substring(0, 8);
    const placedOn = new Date(order.order_date || order.created_at || Date.now())
      .toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
    const count = (items || []).length;
    const discount = Number(order.discount_amount || 0);
    const moneyLines = discount > 0
      ? `Subtotal: ${money(order.subtotal ?? totalAmount)}\nDiscount: -${money(discount)}\n*Total: ${money(totalAmount)}*`
      : `*Total: ${money(totalAmount)}*`;
    const message = `🛒 *Order Confirmation*\n\nHi *${retailer.name}*, your order *#${shortId}* has been placed.\n${placedOn} · ${count} item${count === 1 ? '' : 's'}\n\n${itemLines}\n\n${moneyLines}\n\nThank you for your order! Send *my orders* to see your last 3.`;

    // Send via Twilio
    const accountSid = Deno.env.get('TWILIO_ACCOUNT_SID');
    if (!accountSid) throw new Error('TWILIO_ACCOUNT_SID not configured');
    const authToken = Deno.env.get('TWILIO_AUTH_TOKEN');
    if (!authToken) throw new Error('TWILIO_AUTH_TOKEN not configured');

    const fromNumber = Deno.env.get('TWILIO_WHATSAPP_NUMBER') || '+917411681616';
    const toNumber = retailer.phone.startsWith('+') ? retailer.phone : `+91${retailer.phone.replace(/\D/g, '')}`;

    const twilioUrl = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`;
    const base64Auth = btoa(`${accountSid}:${authToken}`);

    const sendTemplate = async () => {
      const contentVariables = JSON.stringify({
        "1": shortId,
        "2": `₹${Number(totalAmount).toFixed(2)}`,
      });
      return fetch(twilioUrl, {
        method: 'POST',
        headers: {
          'Authorization': `Basic ${base64Auth}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          To: `whatsapp:${toNumber}`,
          From: `whatsapp:${fromNumber}`,
          ContentSid: 'HX2b27e4c3a2353117297ef3d48c04e292',
          ContentVariables: contentVariables,
        }),
      });
    };

    let response: Response;
    let result: any;

    // A very long confirmation (many items) is split at line breaks into parts of at most 1,500 characters
    // so nothing is cut off. Most orders are a single message.
    const splitMessage = (text: string, limit = 1500): string[] => {
      if (text.length <= limit) return [text];
      const parts: string[] = [];
      let current = '';
      for (const line of text.split('\n')) {
        const piece = line.length > limit ? line.slice(0, limit) : line;
        if (current && (current + '\n' + piece).length > limit) { parts.push(current); current = piece; }
        else current = current ? current + '\n' + piece : piece;
      }
      if (current) parts.push(current);
      return parts;
    };
    const sendFreeForm = (text: string) => fetch(twilioUrl, {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${base64Auth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        To: `whatsapp:${toNumber}`,
        From: `whatsapp:${fromNumber}`,
        Body: text,
      }),
    });

    if (hasActiveSession) {
      // Within 24h window — try free-form first
      const parts = splitMessage(message);
      response = await sendFreeForm(parts[0]);
      result = await response.json();
      for (let i = 1; i < parts.length && response.ok; i++) {
        response = await sendFreeForm(parts[i]);
        result = await response.json();
      }

      if (!response.ok && result.code === 63016) {
        console.log('Outside 24-hour window per Twilio, falling back to template');
        response = await sendTemplate();
        result = await response.json();
      }
    } else {
      // No active session — go straight to approved template
      response = await sendTemplate();
      result = await response.json();
    }

    console.log(`✅ Order confirmation sent for order ${shortId} to ${toNumber}`, JSON.stringify(result));

    return new Response(
      JSON.stringify({ ok: response.ok, result }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('❌ Order confirmation WhatsApp failed:', error);
    return new Response(
      JSON.stringify({ error: (error as Error).message }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
