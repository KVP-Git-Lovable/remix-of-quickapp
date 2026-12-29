// Public endpoint: a Windows agent exchanges a one-time pairing code for its
// device token. This is the ONLY place a device token is created; it is
// returned once and stored only as a SHA-256 hash.
// Protections (enforced in tally_redeem_pairing_code):
//   * codes are stored only as SHA-256 hashes and expire;
//   * redemption is a single atomic UPDATE, so a code pairs exactly once even
//     under concurrent attempts;
//   * a previously connected device keeps working until this call succeeds,
//     then its token stops working;
//   * failed attempts are rate limited per caller address;
//   * unknown, malformed, expired, consumed and revoked codes all produce the
//     same response.
import { z } from "npm:zod@3.23.8";
import {
  corsHeaders,
  errorResponse,
  HttpError,
  json,
  randomToken,
  readJson,
  serviceClient,
  sha256,
} from "../_shared/tally/context.ts";
import { normalizeTallySyncConfig } from "../_shared/tally/rules.ts";
import {
  clientAddress,
  GENERIC_PAIRING_ERROR,
  isPlausiblePairingCode,
  normalizePairingCode,
} from "../_shared/tally/security.ts";

// pairing_code is validated separately so that every bad code yields the same generic error.
const PairSchema = z.object({
  pairing_code: z.unknown(),
  agent_name: z.string().trim().min(1).max(120).optional(),
  agent_version: z.string().trim().min(1).max(60).optional(),
  tally_port: z.number().int().min(1).max(65535).optional(),
});

const invalidPairing = () => new HttpError(401, "invalid_pairing_code", GENERIC_PAIRING_ERROR);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Use POST", code: "method_not_allowed" }, 405);

  try {
    const parsed = PairSchema.safeParse(await readJson(req));
    if (!parsed.success) {
      throw new HttpError(400, "validation_failed", JSON.stringify(parsed.error.flatten().fieldErrors));
    }
    const code = normalizePairingCode(parsed.data.pairing_code);
    // A malformed code is still sent through the rate limiter (as a hash that cannot match).
    const codeHash = isPlausiblePairingCode(code) ? await sha256(code) : "";

    const agentToken = randomToken("tally_agent_");
    const admin = serviceClient();
    const { data, error } = await admin.rpc("tally_redeem_pairing_code", {
      p_code_hash: codeHash,
      p_new_token_hash: await sha256(agentToken),
      p_client_key: await sha256(`tally-pair:${clientAddress(req.headers)}`),
      p_agent_name: parsed.data.agent_name ?? null,
      p_tally_port: parsed.data.tally_port ?? null,
      p_agent_version: parsed.data.agent_version ?? null,
    });
    if (error) throw new HttpError(500, "pairing_failed", "Unable to complete pairing", error.message);

    const result = (data as any)?.result;
    if (result === "rate_limited") {
      return json(
        { error: "Too many pairing attempts. Try again later.", code: "too_many_attempts" },
        429,
        { "Retry-After": "900" },
      );
    }
    if (result !== "paired") throw invalidPairing();

    return json({
      kind: "agent_paired",
      agent_id: (data as any).agent_id,
      tenant_id: (data as any).tenant_id,
      agent_token: agentToken,
      sync_config: normalizeTallySyncConfig((data as any).sync_config),
      heartbeat_interval_seconds: 30,
      message: "Store this token securely on this device now. It cannot be retrieved later.",
    });
  } catch (error) {
    return errorResponse(error);
  }
});
