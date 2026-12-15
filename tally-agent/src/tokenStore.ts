// Device-token storage.
//
// The token is a bearer credential. It is never written to disk in plaintext:
// EncryptedFileTokenStore only ever persists the output of a SecretCipher, and
// refuses to save when no cipher is available.
//
// Ciphers:
//   * DpapiCipher        - Windows DPAPI (current user) through the built-in
//                          Windows PowerShell. No dependencies; used by the CLI.
//   * safeStorageCipher  - adapter for Electron's safeStorage (which is DPAPI
//                          on Windows). The Electron shell passes
//                          `electron.safeStorage` in; this module never imports
//                          Electron.
import { spawn } from "node:child_process";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { AgentError } from "./errors.ts";

export interface TokenStore {
  /** Whether save() can work at all. Checked before a one-time pairing code is spent. */
  available?(): Promise<boolean>;
  load(): Promise<string | null>;
  save(token: string): Promise<void>;
  clear(): Promise<void>;
}

export interface SecretCipher {
  readonly scheme: string;
  isAvailable(): Promise<boolean>;
  encrypt(plaintext: string): Promise<Buffer>;
  decrypt(ciphertext: Buffer): Promise<string>;
  /** True, once, after a decrypt whose data should be encrypted again (the operating system rotated its key). */
  takeReEncryptHint?(): boolean;
}

/** Keeps the token in memory only (tests, or a host that manages persistence itself). */
export class MemoryTokenStore implements TokenStore {
  #token: string | null;
  constructor(initial: string | null = null) { this.#token = initial; }
  async load() { return this.#token; }
  async save(token: string) { this.#token = token; }
  async clear() { this.#token = null; }
}

interface StoredSecret { v: 1; scheme: string; data: string }

export class EncryptedFileTokenStore implements TokenStore {
  #path: string;
  #cipher: SecretCipher;

  constructor(path: string, cipher: SecretCipher) {
    this.#path = path;
    this.#cipher = cipher;
  }

  async available(): Promise<boolean> {
    try { return await this.#cipher.isAvailable(); } catch { return false; }
  }

  async load(): Promise<string | null> {
    let raw: string;
    try {
      raw = await readFile(this.#path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new AgentError("token_store_unreadable", "The saved credential could not be read", { cause: error });
    }
    let stored: StoredSecret;
    try {
      stored = JSON.parse(raw);
    } catch {
      throw new AgentError("token_store_corrupt", "The saved credential is corrupt; pair the agent again");
    }
    if (stored?.v !== 1 || typeof stored.data !== "string" || stored.scheme !== this.#cipher.scheme) {
      throw new AgentError("token_store_corrupt", "The saved credential is not usable on this installation; pair the agent again");
    }
    try {
      const token = await this.#cipher.decrypt(Buffer.from(stored.data, "base64"));
      if (token && this.#cipher.takeReEncryptHint?.()) {
        // Best effort: the credential just read stays valid whether or not this succeeds.
        await this.save(token).catch(() => undefined);
      }
      return token || null;
    } catch (error) {
      // Typical cause: the file was copied to another Windows user or machine.
      throw new AgentError("token_store_locked", "The saved credential cannot be decrypted by this Windows user; pair the agent again", { cause: error });
    }
  }

  async save(token: string): Promise<void> {
    if (!token) throw new AgentError("token_store_invalid", "Refusing to save an empty credential");
    if (!(await this.#cipher.isAvailable())) {
      // Never fall back to plaintext.
      throw new AgentError("token_store_unavailable", "Secure credential storage is not available on this system");
    }
    const encrypted = await this.#cipher.encrypt(token);
    const stored: StoredSecret = { v: 1, scheme: this.#cipher.scheme, data: encrypted.toString("base64") };
    await mkdir(dirname(this.#path), { recursive: true });
    const temp = `${this.#path}.tmp`;
    await writeFile(temp, JSON.stringify(stored), { encoding: "utf8", mode: 0o600 });
    await rename(temp, this.#path);
  }

  async clear(): Promise<void> {
    await rm(this.#path, { force: true });
  }
}

// ---------------------------------------------------------------------------
// Electron safeStorage adapter
// ---------------------------------------------------------------------------
/**
 * The subset of Electron's `safeStorage` this agent needs. Current Electron
 * offers asynchronous methods and deprecates the synchronous ones; the adapter
 * uses the asynchronous ones when they exist. Data written by either can be
 * read by the asynchronous method.
 */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
  isAsyncEncryptionAvailable?(): Promise<boolean>;
  encryptStringAsync?(plainText: string): Promise<Buffer>;
  decryptStringAsync?(encrypted: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>;
}

export function safeStorageCipher(safeStorage: SafeStorageLike): SecretCipher {
  let reEncrypt = false;
  return {
    scheme: "electron-safe-storage",
    isAvailable: async () => (safeStorage.isAsyncEncryptionAvailable
      ? safeStorage.isAsyncEncryptionAvailable()
      : safeStorage.isEncryptionAvailable()),
    encrypt: async (plaintext) => (safeStorage.encryptStringAsync
      ? safeStorage.encryptStringAsync(plaintext)
      : safeStorage.encryptString(plaintext)),
    decrypt: async (ciphertext) => {
      if (!safeStorage.decryptStringAsync) return safeStorage.decryptString(ciphertext);
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(ciphertext);
      reEncrypt = shouldReEncrypt === true;
      return result;
    },
    takeReEncryptHint: () => {
      const hint = reEncrypt;
      reEncrypt = false;
      return hint;
    },
  };
}

// ---------------------------------------------------------------------------
// Windows DPAPI through Windows PowerShell
// ---------------------------------------------------------------------------
// The secret goes to the child process on stdin (base64), never on the command
// line, so it is not visible in the process list or in shell history.
const PS_PRELUDE =
  "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;" +
  "$e=[Text.Encoding]::UTF8.GetBytes('QuickAppTallyConnector.v1');" +
  "$b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());" +
  "$s=[Security.Cryptography.DataProtectionScope]::CurrentUser;";
const PS_PROTECT = PS_PRELUDE +
  "[Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$e,$s)))";
const PS_UNPROTECT = PS_PRELUDE +
  "[Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($b,$e,$s)))";

function runPowerShell(script: string, stdinBase64: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error("credential helper timed out")); }, 30_000);
    child.stdout.setEncoding("utf8").on("data", (chunk) => { out += chunk; });
    child.stderr.resume(); // discard: error text is never surfaced or logged
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0 || !out.trim()) reject(new Error("credential helper failed"));
      else resolve(Buffer.from(out.trim(), "base64"));
    });
    child.stdin.end(stdinBase64);
  });
}

export class DpapiCipher implements SecretCipher {
  readonly scheme = "windows-dpapi-user";
  async isAvailable(): Promise<boolean> {
    return process.platform === "win32";
  }
  async encrypt(plaintext: string): Promise<Buffer> {
    return runPowerShell(PS_PROTECT, Buffer.from(plaintext, "utf8").toString("base64"));
  }
  async decrypt(ciphertext: Buffer): Promise<string> {
    return (await runPowerShell(PS_UNPROTECT, ciphertext.toString("base64"))).toString("utf8");
  }
}
