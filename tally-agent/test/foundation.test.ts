// Configuration, logging redaction and token storage.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveConfig, SUPPORTED_RECORD_TYPES } from "../src/config.ts";
import { AgentError } from "../src/errors.ts";
import { createLogger, redactText, redactValue } from "../src/logger.ts";
import { fileLogSink } from "../src/logSinks.ts";
import {
  DpapiCipher, EncryptedFileTokenStore, MemoryTokenStore, safeStorageCipher, type SecretCipher,
} from "../src/tokenStore.ts";
import { PAIRING_CODE, TOKEN } from "./helpers.ts";

const rejectsWith = (code: string) => (error: unknown) => error instanceof AgentError && error.code === code;

// A reversible stand-in for DPAPI/safeStorage. It only has to prove that the
// store writes cipher output, never the plaintext.
function fakeCipher(available = true): SecretCipher {
  return {
    scheme: "test-cipher",
    isAvailable: async () => available,
    encrypt: async (plain) => Buffer.from(Buffer.from(plain, "utf8").map((byte) => byte ^ 0x5a)),
    decrypt: async (data) => Buffer.from(data.map((byte) => byte ^ 0x5a)).toString("utf8"),
  };
}

test("config: defaults, validation and transport safety", () => {
  const config = resolveConfig({ supabaseUrl: "https://abc.supabase.co/" }, {});
  assert.equal(config.supabaseUrl, "https://abc.supabase.co");
  assert.equal(config.tallyUrl, "http://localhost:9000");
  assert.equal(config.tallyPort, 9000);
  assert.equal(config.agentName, "QuickApp Tally Connector");
  assert.equal(config.agentVersion, "0.5.0");
  assert.deepEqual([...SUPPORTED_RECORD_TYPES], ["PULL_MASTERS"]);

  // Environment overrides the file.
  assert.equal(resolveConfig({ supabaseUrl: "https://a.supabase.co", tallyPort: 9000 }, { QTC_TALLY_PORT: "9002" }).tallyUrl, "http://localhost:9002");

  assert.throws(() => resolveConfig({}, {}), rejectsWith("invalid_config"));
  // The device token must not travel over cleartext HTTP...
  assert.throws(() => resolveConfig({ supabaseUrl: "http://abc.supabase.co" }, {}), rejectsWith("invalid_config"));
  // ...except to a backend running on this machine (local testing).
  assert.equal(resolveConfig({ supabaseUrl: "http://localhost:54321" }, {}).supabaseUrl, "http://localhost:54321");
  // Accounting data is only read from this machine.
  assert.throws(() => resolveConfig({ supabaseUrl: "https://a.supabase.co", tallyUrl: "http://192.168.1.20:9000" }, {}), rejectsWith("invalid_config"));
  assert.throws(() => resolveConfig({ supabaseUrl: "https://a.supabase.co", tallyPort: 70000 }, {}), rejectsWith("invalid_config"));
});

test("logging: credentials never reach a log line", () => {
  const lines: string[] = [];
  const logger = createLogger({ level: "debug", sinks: [(line) => lines.push(line)] });
  logger.addSecret("s3cret-value-xyz");
  logger.info(`token ${TOKEN} code ${PAIRING_CODE} raw s3cret-value-xyz`, {
    agent_token: TOKEN,
    headers: { Authorization: `Bearer ${TOKEN}` },
    note: `sent Bearer ${TOKEN}`,
    nested: [{ pairing_code: PAIRING_CODE, ok: true }],
    error: new Error(`failed with ${TOKEN}`),
  });
  const output = lines.join("\n");
  assert.equal(lines.length, 1);
  assert.equal(output.includes(TOKEN), false);
  assert.equal(output.includes(TOKEN.slice(12)), false);
  assert.equal(output.includes(PAIRING_CODE), false);
  assert.equal(output.includes("s3cret-value-xyz"), false);
  assert.match(output, /"ok":true/);

  assert.equal(redactText(`x ${TOKEN} y`), "x tally_agent_[redacted] y");
  assert.deepEqual(redactValue({ token: "abc", count: 2 }), { token: "[redacted]", count: 2 });
});

test("logging: level filter and broken sinks do not break the agent", () => {
  const lines: string[] = [];
  const logger = createLogger({ level: "warn", sinks: [() => { throw new Error("disk full"); }, (line) => lines.push(line)] });
  logger.info("hidden");
  logger.warn("shown");
  assert.equal(lines.length, 1);
  assert.match(lines[0], /WARN\s+shown/);
});

test("token storage: memory store", async () => {
  const store = new MemoryTokenStore();
  assert.equal(await store.load(), null);
  await store.save(TOKEN);
  assert.equal(await store.load(), TOKEN);
  await store.clear();
  assert.equal(await store.load(), null);
});

test("token storage: the file never contains the plaintext token", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qtc-test-"));
  try {
    const path = join(dir, "nested", "credential.dat");
    const store = new EncryptedFileTokenStore(path, fakeCipher());
    assert.equal(await store.load(), null, "no file yet");
    await store.save(TOKEN);
    const onDisk = await readFile(path, "utf8");
    assert.equal(onDisk.includes(TOKEN), false);
    assert.equal(onDisk.includes(TOKEN.slice(12)), false);
    assert.equal(JSON.parse(onDisk).scheme, "test-cipher");
    assert.equal(await store.load(), TOKEN);
    await store.clear();
    assert.equal(await store.load(), null);
    await store.clear(); // idempotent
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("token storage: refuses to save without encryption, and rejects unusable files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qtc-test-"));
  try {
    const path = join(dir, "credential.dat");
    await assert.rejects(new EncryptedFileTokenStore(path, fakeCipher(false)).save(TOKEN), rejectsWith("token_store_unavailable"));
    await assert.rejects(readFile(path), /ENOENT/, "nothing may be written when encryption is unavailable");
    await assert.rejects(new EncryptedFileTokenStore(path, fakeCipher()).save(""), rejectsWith("token_store_invalid"));

    await writeFile(path, "not json", "utf8");
    await assert.rejects(new EncryptedFileTokenStore(path, fakeCipher()).load(), rejectsWith("token_store_corrupt"));
    // A file written with a different scheme (e.g. copied from another installation).
    await writeFile(path, JSON.stringify({ v: 1, scheme: "other", data: "AAAA" }), "utf8");
    await assert.rejects(new EncryptedFileTokenStore(path, fakeCipher()).load(), rejectsWith("token_store_corrupt"));
    // Decryption failure (another Windows user).
    const failing: SecretCipher = { ...fakeCipher(), decrypt: async () => { throw new Error("key not valid"); } };
    await writeFile(path, JSON.stringify({ v: 1, scheme: "test-cipher", data: "AAAA" }), "utf8");
    await assert.rejects(new EncryptedFileTokenStore(path, failing).load(), rejectsWith("token_store_locked"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("token storage: Electron safeStorage adapter", async () => {
  const calls: string[] = [];
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => { calls.push("encrypt"); return Buffer.from(plain.split("").reverse().join(""), "utf8"); },
    decryptString: (data: Buffer) => { calls.push("decrypt"); return data.toString("utf8").split("").reverse().join(""); },
  };
  const dir = await mkdtemp(join(tmpdir(), "qtc-test-"));
  try {
    const store = new EncryptedFileTokenStore(join(dir, "credential.dat"), safeStorageCipher(safeStorage));
    await store.save(TOKEN);
    assert.equal(await store.load(), TOKEN);
    assert.deepEqual(calls, ["encrypt", "decrypt"]);
    const unavailable = safeStorageCipher({ ...safeStorage, isEncryptionAvailable: () => false });
    await assert.rejects(new EncryptedFileTokenStore(join(dir, "c2.dat"), unavailable).save(TOKEN), rejectsWith("token_store_unavailable"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("token storage: real Windows DPAPI round trip", { skip: process.platform !== "win32" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "qtc-test-"));
  try {
    const path = join(dir, "credential.dat");
    const store = new EncryptedFileTokenStore(path, new DpapiCipher());
    await store.save(TOKEN);
    const onDisk = await readFile(path, "utf8");
    assert.equal(onDisk.includes(TOKEN), false);
    assert.equal(onDisk.includes(Buffer.from(TOKEN).toString("base64").slice(0, 24)), false, "not merely base64 encoded");
    assert.equal(await new EncryptedFileTokenStore(path, new DpapiCipher()).load(), TOKEN);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("logging: lines and file names use this computer's clock", () => {
  const lines: string[] = [];
  createLogger({ now: () => new Date(2026, 11, 15, 17, 2, 9, 5), sinks: [(line) => lines.push(line)] }).info("Agent stopped");
  assert.equal(lines[0], "2026-12-15 17:02:09.005 INFO  Agent stopped");

  // Just after midnight it is already the new day, whatever the time in UTC.
  const dir = mkdtempSync(join(tmpdir(), "qa-log-"));
  try {
    fileLogSink(dir, () => new Date(2026, 11, 15, 0, 30))("first line", "info");
    fileLogSink(dir, () => new Date(2026, 11, 15, 23, 30))("last line", "info");
    assert.equal(readFileSync(join(dir, "logs", "agent-2026-12-15.log"), "utf8"), "first line\nlast line\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
