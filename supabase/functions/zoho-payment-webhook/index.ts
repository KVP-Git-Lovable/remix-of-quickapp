// Zoho Payments SANDBOX tells us about a payment: see handler.ts.
import { serviceClient } from "../_shared/zoho-payments/server.ts";
import { handleWebhook } from "./handler.ts";

Deno.serve((req) => handleWebhook(req, {
  admin: serviceClient(),
  signingKey: Deno.env.get("ZOHO_PAY_SANDBOX_WEBHOOK_SIGNING_KEY") ?? "",
  accountId: Deno.env.get("ZOHO_PAY_SANDBOX_ACCOUNT_ID") ?? "",
}));
