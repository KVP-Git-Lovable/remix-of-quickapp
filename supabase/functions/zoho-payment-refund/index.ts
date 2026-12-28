// Refunds of test payments through Zoho Payments SANDBOX: see handler.ts.
import { readZohoConfig, serviceClient } from "../_shared/zoho-payments/server.ts";
import { hasRow, organizationOf } from "../_shared/organization.ts";
import { handleRefund } from "./handler.ts";

Deno.serve((req) => {
  const admin = serviceClient();
  return handleRefund(req, {
    admin,
    config: readZohoConfig(),
    userIdOf: async (token) => {
      const { data, error } = await admin.auth.getUser(token);
      return error ? null : data?.user?.id ?? null;
    },
    mayHandle: async (userId, table, id) => {
      const org = await organizationOf(admin, userId);
      return org !== null && await hasRow(admin, org, table, id);
    },
  });
});
