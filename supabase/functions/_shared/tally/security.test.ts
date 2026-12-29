// Runs under both runtimes without any dependency:
//   node --test supabase/functions/_shared/tally/security.test.ts   (Node 22.18+/24)
//   deno test supabase/functions/_shared/tally/security.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import {
  AVAILABLE_MANUAL_COMMANDS,
  isAvailableManualCommand,
  isPlausibleCompanyGuid,
  TALLY_STATUSES,
  clientAddress,
  GENERIC_AGENT_AUTH_ERROR,
  GENERIC_PAIRING_ERROR,
  isManualCommand,
  isPlausiblePairingCode,
  isUuid,
  normalizePairingCode,
  parseManualJob,
  randomToken,
  sha256Hex,
} from "./security.ts";

const AGENT_ID = "0b0f6a52-3d0c-4c57-9a3e-2f3a5f0f8c11";
const validJob = {
  source_product: "quickapp",
  direction: "TALLY_TO_APP",
  record_type: "PULL_MASTERS",
  external_id: AGENT_ID,
  idempotency_key: "quickapp:pull_masters:1",
  payload: { requested_at: "2026-12-10T00:00:00Z" },
};

test("manual commands: only the three Admin Panel commands are recognised", () => {
  assert.equal(isManualCommand("PULL_MASTERS"), true);
  assert.equal(isManualCommand("PULL_OUTSTANDING"), true);
  assert.equal(isManualCommand("RUN_SYNC"), true);
  for (const value of ["INVOICE", "RECEIPT", "pull_masters", "", null, undefined, 7, {}]) {
    assert.equal(isManualCommand(value), false);
  }
});

test("MVP: only PULL_MASTERS is available; the deferred commands are recognised but not runnable", () => {
  assert.deepEqual([...AVAILABLE_MANUAL_COMMANDS], ["PULL_MASTERS"]);
  assert.equal(isAvailableManualCommand("PULL_MASTERS"), true);
  for (const value of ["PULL_OUTSTANDING", "RUN_SYNC", "INVOICE", "pull_masters", "", null, undefined]) {
    assert.equal(isAvailableManualCommand(value), false);
  }
});

test("agent-reported Tally statuses and company identifiers are bounded", () => {
  assert.deepEqual([...TALLY_STATUSES], ["connected", "disconnected", "no_company", "error"]);
  // company_mismatch and unknown are decided by the server, never reported by the agent.
  assert.equal((TALLY_STATUSES as readonly string[]).includes("company_mismatch"), false);
  assert.equal(isPlausibleCompanyGuid("a1b2c3d4-0000-1111-2222-333344445555-00000001"), true);
  assert.equal(isPlausibleCompanyGuid("  GUID-1  "), true);
  for (const value of ["", "   ", "x".repeat(201), "guid\nwith-newline", "guid\u0000", null, undefined, 42, {}]) {
    assert.equal(isPlausibleCompanyGuid(value), false);
  }
});

test("browser enqueue accepts a well-formed manual command", () => {
  assert.deepEqual(parseManualJob(validJob), {
    command: "PULL_MASTERS",
    idempotencyKey: "quickapp:pull_masters:1",
    agentId: AGENT_ID,
  });
  assert.deepEqual(parseManualJob({ direction: "TALLY_TO_APP", record_type: "RUN_SYNC", idempotency_key: " k " }), {
    command: "RUN_SYNC",
    idempotencyKey: "k",
    agentId: null,
  });
});

test("browser enqueue refuses APP_TO_TALLY financial records", () => {
  for (const recordType of ["INVOICE", "RECEIPT", "RETAILER", "PULL_MASTERS"]) {
    const result = parseManualJob({ ...validJob, direction: "APP_TO_TALLY", record_type: recordType });
    assert.equal(typeof result, "string");
  }
});

test("browser enqueue refuses free-form record types, products and identifiers", () => {
  assert.equal(typeof parseManualJob({ ...validJob, record_type: "INVOICE" }), "string");
  assert.equal(typeof parseManualJob({ ...validJob, source_product: "otherproduct" }), "string");
  assert.equal(typeof parseManualJob({ ...validJob, external_id: "not-a-uuid" }), "string");
  assert.equal(typeof parseManualJob({ ...validJob, idempotency_key: "" }), "string");
  assert.equal(typeof parseManualJob({ ...validJob, idempotency_key: "x".repeat(201) }), "string");
  assert.equal(typeof parseManualJob(null), "string");
  assert.equal(typeof parseManualJob([validJob]), "string");
  assert.equal(typeof parseManualJob("PULL_MASTERS"), "string");
});

test("the client payload never survives parsing (the server builds its own)", () => {
  const result = parseManualJob({ ...validJob, payload: { voucher: "forged" }, tenant_id: "forged" });
  assert.equal(typeof result, "object");
  assert.deepEqual(Object.keys(result as object).sort(), ["agentId", "command", "idempotencyKey"]);
});

test("pairing codes are normalised before hashing", () => {
  assert.equal(normalizePairingCode("  tally-ab12cd34ef56 \n"), "TALLY-AB12CD34EF56");
  assert.equal(normalizePairingCode("TALLY-AB12 CD34 EF56"), "TALLY-AB12CD34EF56");
  assert.equal(normalizePairingCode(undefined), "");
  assert.equal(normalizePairingCode(12345), "");
});

test("malformed pairing codes are recognised without a database call", () => {
  assert.equal(isPlausiblePairingCode("TALLY-AB12CD34EF56"), true);
  for (const value of ["", "TALLY-", "TALLY-XYZ", "AB12CD34EF56", "TALLY-AB12CD34EF5", "TALLY-AB12CD34EF567", "TALLY-AB12C-D34EF-56789-0ABCD",
    "TALLY-AB12CD34EF5G", "tally-ab12cd34ef56", "TALLY-AB12C'; DROP TABLE x;--", "TALLY-" + "A".repeat(61)]) {
    assert.equal(isPlausiblePairingCode(value), false);
  }
});

test("authentication failures share one generic message each", () => {
  assert.equal(/expired|invalid/i.test(GENERIC_PAIRING_ERROR), true);
  assert.equal(/used|consumed|not found|unknown|rate/i.test(GENERIC_PAIRING_ERROR), false);
  assert.equal(/not found|unknown agent|expired/i.test(GENERIC_AGENT_AUTH_ERROR), false);
});

test("sha256Hex matches the known SHA-256 test vector (same digest PostgreSQL stores)", async () => {
  assert.equal(await sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal((await sha256Hex("")).length, 64);
});

test("device tokens carry 256 random bits and never repeat", () => {
  const tokens = new Set(Array.from({ length: 200 }, () => randomToken("tally_agent_")));
  assert.equal(tokens.size, 200);
  for (const token of tokens) assert.match(token, /^tally_agent_[0-9a-f]{64}$/);
});

test("uuid check rejects near misses", () => {
  assert.equal(isUuid(AGENT_ID), true);
  assert.equal(isUuid(AGENT_ID.toUpperCase()), true);
  assert.equal(isUuid(AGENT_ID.slice(1)), false);
  assert.equal(isUuid(`${AGENT_ID} OR 1=1`), false);
  assert.equal(isUuid(null), false);
});

test("rate-limit key uses the platform address and falls back to one shared bucket", () => {
  assert.equal(clientAddress(new Headers({ "cf-connecting-ip": "203.0.113.7", "x-forwarded-for": "10.0.0.1" })), "203.0.113.7");
  assert.equal(clientAddress(new Headers({ "x-forwarded-for": "198.51.100.4, 10.0.0.1" })), "198.51.100.4");
  assert.equal(clientAddress(new Headers()), "unknown");
  assert.equal(clientAddress(new Headers({ "x-forwarded-for": " , " })), "unknown");
  assert.equal(clientAddress(new Headers({ "x-real-ip": "a".repeat(500) })).length, 100);
});
