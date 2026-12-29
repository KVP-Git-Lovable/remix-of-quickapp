// Not available on the classic cloud. The connector takes HTTP 404 as "this
// QuickApp speaks the classic contract" (tally-agent/src/agent.ts), so nothing
// else may be answered here until the security hardening migration is applied.
// The real function is in supabase/functions-hardened/.
Deno.serve(() =>
  new Response(JSON.stringify({ error: "Not available", code: "not_found" }), {
    status: 404,
    headers: { "Content-Type": "application/json" },
  })
);
