// Customer portal: a shop logs in with a code sent to its phone.
//
//   { action: "send", phone }          sends a code
//   { action: "check", phone, code }   returns a pass, or the shops to choose from
//   { action: "choose", ticket, shop } returns a pass for one of those shops
//
// The rules (limits, tries, how long things last) are in the database, schema
// shop_portal. This function never says whether a number belongs to a shop,
// and never logs a number, a code or a pass. It works for no organization: the
// shop, and with it the organization, is known only after the code is checked.
import { z } from "npm:zod@3.23.8";
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { smsSender } from "../_shared/portalSms.ts";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("send"), phone: z.string().trim().min(10).max(20) }),
  z.object({ action: z.literal("check"), phone: z.string().trim().min(10).max(20), code: z.string().trim().regex(/^\d{6}$/) }),
  z.object({ action: z.literal("choose"), ticket: z.string().regex(/^[0-9a-f]{64}$/), shop: z.string().uuid() }),
]);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" } });

/** Where the request comes from, for the limit on codes. The daily limit in the database holds even if this is made up. */
const askedFrom = (req: Request) =>
  (req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0] ?? "").trim().slice(0, 64) || null;

// deno-lint-ignore no-explicit-any
const afterTheAnswer = (work: Promise<unknown>) => (globalThis as any).EdgeRuntime?.waitUntil?.(work);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ status: "invalid" }, 405);
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ status: "invalid" }, 400);
  const ask = parsed.data;

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const rpc = async (name: string, args: Record<string, unknown>) => {
    const { data, error } = await db.rpc(name, args);
    if (error) throw new Error(`${name}: ${error.code}`);
    return data;
  };

  try {
    if (ask.action === "check") return json(await rpc("portal_check_code", { p_phone: ask.phone, p_code: ask.code }));
    if (ask.action === "choose") return json(await rpc("portal_choose_shop", { p_ticket: ask.ticket, p_shop: ask.shop }));

    const send = smsSender((name) => Deno.env.get(name), async (p_phone, p_message) => {
      await rpc("portal_pretend_sms", { p_phone, p_message });
      return null;
    });
    if (!send) return json({ status: "not_set_up" }, 503);
    const { send_to, code, ...answer } = await rpc("portal_request_code", { p_phone: ask.phone, p_from: askedFrom(req) });
    // Sent after the answer: waiting for it would tell a number of a shop from any other.
    if (send_to) {
      const work = send(send_to, code)
        .then((problem) => { if (problem) console.error("[portal-login] code not sent:", problem); })
        .catch((e) => console.error("[portal-login] code not sent:", e instanceof Error ? e.name : "error"));
      afterTheAnswer(work);
    }
    return json(answer);
  } catch (e) {
    console.error("[portal-login]", e instanceof Error ? e.message : e);
    return json({ status: "failed" }, 500);
  }
});
