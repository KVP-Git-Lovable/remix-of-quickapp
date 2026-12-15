// Secure credential storage as the desktop application uses it (the agent's
// encrypted file store with Electron's safeStorage), plus the application's
// own preferences and the Start-with-Windows registration.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentError } from "../../src/errors.ts";
import { EncryptedFileTokenStore, safeStorageCipher, type SafeStorageLike } from "../../src/tokenStore.ts";
import { TOKEN } from "../../test/helpers.ts";
import { memoryConfigSource } from "../../src/service.ts";
import { readAppConfig, withBuiltInAddress } from "../src/main/appConfig.ts";
import { AutoStart, HIDDEN_ARG, startedHidden } from "../src/main/autostart.ts";
import { DEFAULT_PREFERENCES, FilePreferencesStore } from "../src/main/preferences.ts";
import { FakeLoginApp } from "./helpers.ts";

/** Stands in for Electron's safeStorage: reversible, and visibly not the plaintext. */
function fakeSafeStorage(options: { available?: boolean; rotate?: boolean } = {}) {
  const calls: string[] = [];
  const scramble = (text: string) => Buffer.from(`enc:${Buffer.from(text, "utf8").toString("hex")}`, "utf8");
  const unscramble = (data: Buffer) => {
    const text = data.toString("utf8");
    if (!text.startsWith("enc:")) throw new Error("not decryptable");
    return Buffer.from(text.slice(4), "hex").toString("utf8");
  };
  const storage: Required<SafeStorageLike> = {
    isEncryptionAvailable: () => { calls.push("sync:available"); return options.available ?? true; },
    encryptString: (text) => { calls.push("sync:encrypt"); return scramble(text); },
    decryptString: (data) => { calls.push("sync:decrypt"); return unscramble(data); },
    isAsyncEncryptionAvailable: async () => { calls.push("async:available"); return options.available ?? true; },
    encryptStringAsync: async (text) => { calls.push("async:encrypt"); return scramble(text); },
    decryptStringAsync: async (data) => {
      calls.push("async:decrypt");
      const shouldReEncrypt = options.rotate === true;
      options.rotate = false;
      return { result: unscramble(data), shouldReEncrypt };
    },
  };
  return { storage, calls };
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "qtc-desktop-"));
}

test("credential storage: the token is encrypted before it is written and read back intact", async () => {
  const dir = tempDir();
  try {
    const { storage, calls } = fakeSafeStorage();
    const path = join(dir, "credential.dat");
    const store = new EncryptedFileTokenStore(path, safeStorageCipher(storage));
    assert.equal(await store.load(), null);
    await store.save(TOKEN);

    const onDisk = readFileSync(path, "utf8");
    assert.equal(onDisk.includes(TOKEN), false);
    assert.equal(onDisk.includes("tally_agent_"), false);
    assert.equal(JSON.parse(onDisk).scheme, "electron-safe-storage");
    assert.deepEqual(readdirSync(dir), ["credential.dat"], "no temporary or plaintext copy is left behind");

    assert.equal(await new EncryptedFileTokenStore(path, safeStorageCipher(storage)).load(), TOKEN);
    assert.equal(calls.some((call) => call.startsWith("sync:")), false, "Electron's current asynchronous API is used");

    await store.clear();
    assert.deepEqual(readdirSync(dir), []);
    assert.equal(await store.load(), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("credential storage: without encryption nothing is written (no plaintext fallback)", async () => {
  const dir = tempDir();
  try {
    const { storage } = fakeSafeStorage({ available: false });
    const store = new EncryptedFileTokenStore(join(dir, "credential.dat"), safeStorageCipher(storage));
    assert.equal(await store.available(), false);
    await assert.rejects(store.save(TOKEN), (error: AgentError) => error.code === "token_store_unavailable");
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("credential storage: a credential from another user, machine or the command-line agent is refused, not guessed at", async () => {
  const dir = tempDir();
  try {
    const { storage } = fakeSafeStorage();
    const path = join(dir, "credential.dat");
    const store = new EncryptedFileTokenStore(path, safeStorageCipher(storage));

    writeFileSync(path, JSON.stringify({ v: 1, scheme: "windows-dpapi-user", data: "AAAA" }));
    await assert.rejects(store.load(), (error: AgentError) => error.code === "token_store_corrupt" && /pair the agent again/.test(error.message));

    writeFileSync(path, JSON.stringify({ v: 1, scheme: "electron-safe-storage", data: Buffer.from("garbage").toString("base64") }));
    await assert.rejects(store.load(), (error: AgentError) => error.code === "token_store_locked");

    writeFileSync(path, "{broken");
    await assert.rejects(store.load(), (error: AgentError) => error.code === "token_store_corrupt");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("credential storage: when the operating system rotates its key the credential is encrypted again", async () => {
  const dir = tempDir();
  try {
    const { storage, calls } = fakeSafeStorage();
    const path = join(dir, "credential.dat");
    await new EncryptedFileTokenStore(path, safeStorageCipher(storage)).save(TOKEN);
    const rotating = fakeSafeStorage({ rotate: true });
    const store = new EncryptedFileTokenStore(path, safeStorageCipher(rotating.storage));
    assert.equal(await store.load(), TOKEN);
    assert.deepEqual(rotating.calls, ["async:decrypt", "async:available", "async:encrypt"]);
    assert.equal(await store.load(), TOKEN);
    assert.equal(rotating.calls.filter((call) => call === "async:encrypt").length, 1, "only once");
    assert.ok(calls.length > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("credential storage: older Electron without the asynchronous API still works", async () => {
  const dir = tempDir();
  try {
    const { storage, calls } = fakeSafeStorage();
    const legacy: SafeStorageLike = {
      isEncryptionAvailable: storage.isEncryptionAvailable, encryptString: storage.encryptString, decryptString: storage.decryptString,
    };
    const store = new EncryptedFileTokenStore(join(dir, "credential.dat"), safeStorageCipher(legacy));
    await store.save(TOKEN);
    assert.equal(await store.load(), TOKEN);
    assert.deepEqual(calls, ["sync:available", "sync:encrypt", "sync:decrypt"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("built-in address: read from the build, and unusable values mean none", () => {
  const dir = tempDir();
  try {
    const path = join(dir, "app.config.json");
    assert.deepEqual(readAppConfig(path), { supabaseUrl: "" }, "a missing file");
    writeFileSync(path, JSON.stringify({ supabaseUrl: "https://example.supabase.co/" }));
    assert.deepEqual(readAppConfig(path), { supabaseUrl: "https://example.supabase.co" });
    for (const bad of ['{"supabaseUrl":"http://example.supabase.co"}', '{"supabaseUrl":42}', '{"supabaseUrl":"https://a:b@example.com"}', "{}", "null", "{broken"]) {
      writeFileSync(path, bad);
      assert.deepEqual(readAppConfig(path), { supabaseUrl: "" }, bad);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("built-in address: used unless the settings file names one, and never written to it", () => {
  const stored = memoryConfigSource({ tallyPort: 9100 });
  const source = withBuiltInAddress(stored, "https://example.supabase.co");
  assert.deepEqual(source.read(), { tallyPort: 9100, supabaseUrl: "https://example.supabase.co" });

  source.write({ agentName: "Accounts PC" });
  assert.deepEqual(stored.read(), { tallyPort: 9100, agentName: "Accounts PC" });

  // A developer's test backend in the settings file takes the place of the built-in one.
  source.write({ supabaseUrl: "http://127.0.0.1:54999" });
  assert.equal(source.read().supabaseUrl, "http://127.0.0.1:54999");
  source.write({ supabaseUrl: "  " });
  assert.equal(source.read().supabaseUrl, "https://example.supabase.co");

  assert.equal(withBuiltInAddress(stored, ""), stored, "a build without an address changes nothing");
});

test("preferences: defaults, persistence, and a damaged file", () => {
  const dir = tempDir();
  try {
    const path = join(dir, "desktop.json");
    const store = new FilePreferencesStore(path);
    assert.deepEqual(store.get(), DEFAULT_PREFERENCES);
    assert.equal(DEFAULT_PREFERENCES.minimizeToTray, true);
    assert.equal(DEFAULT_PREFERENCES.autoStartAgent, true);
    assert.equal(DEFAULT_PREFERENCES.startWithWindows, false);

    store.update({ minimizeToTray: false, welcomeDismissed: true });
    const reopened = new FilePreferencesStore(path);
    assert.equal(reopened.get().minimizeToTray, false);
    assert.equal(reopened.get().welcomeDismissed, true);
    assert.equal(reopened.get().autoStartAgent, true);

    // Unknown keys and wrong types are dropped, so the file cannot smuggle anything in.
    writeFileSync(path, JSON.stringify({ minimizeToTray: "no", autoStartAgent: false, token: "x" }));
    const cleaned = new FilePreferencesStore(path).get();
    assert.deepEqual(cleaned, { ...DEFAULT_PREFERENCES, autoStartAgent: false });

    writeFileSync(path, "{broken");
    assert.deepEqual(new FilePreferencesStore(path).get(), DEFAULT_PREFERENCES);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Start with Windows: registered for the installed application only, hidden in the tray", () => {
  const installed = new FakeLoginApp(true);
  const autoStart = new AutoStart(installed, "win32");
  assert.equal(autoStart.available(), true);
  assert.equal(autoStart.isEnabled(), false);
  assert.equal(autoStart.set(true), true);
  assert.deepEqual(installed.calls, [{ openAtLogin: true, args: [HIDDEN_ARG] }]);
  assert.equal(autoStart.isEnabled(), true);
  assert.equal(autoStart.set(false), true);
  assert.equal(autoStart.isEnabled(), false);

  const fromSource = new FakeLoginApp(false);
  const dev = new AutoStart(fromSource, "win32");
  assert.equal(dev.available(), false);
  assert.equal(dev.set(true), false);
  assert.deepEqual(fromSource.calls, []);
  assert.equal(new AutoStart(new FakeLoginApp(true), "linux").available(), false);

  assert.equal(startedHidden(["C:\\app.exe", HIDDEN_ARG]), true);
  assert.equal(startedHidden(["C:\\app.exe"]), false);
});
