// Agent configuration: defaults <- config.json in the data directory <- environment.
// Nothing here is secret. The device token lives only in the token store.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { AgentError } from "./errors.ts";
import type { LogLevel } from "./logger.ts";

export const AGENT_VERSION = "0.6.2";
export const DEFAULT_AGENT_NAME = "QuickApp Tally Connector";
/** Record types this build can execute. The agent never asks the backend for anything else. */
export const SUPPORTED_RECORD_TYPES: readonly string[] = ["PULL_MASTERS"];

/** The settings needed to talk to TallyPrime on this machine. No cloud settings. */
export interface TallyConfig {
  /** TallyPrime's local HTTP endpoint. Loopback only. */
  tallyUrl: string;
  tallyPort: number;
  /** Only needed when several companies are open in TallyPrime at once. */
  tallyCompanyName: string | null;
  tallyTimeoutMs: number;
  /** Master exports can be large; they get their own, longer timeout. */
  tallyExportTimeoutMs: number;
}

export interface AgentConfig extends TallyConfig {
  /** e.g. https://<project>.supabase.co  (the agent appends /functions/v1/...). */
  supabaseUrl: string;
  /** Optional publishable (anon) key sent as the `apikey` header. Not a secret. */
  apiKey: string | null;
  agentName: string;
  agentVersion: string;
  apiTimeoutMs: number;
  /** Used until the backend tells the agent its interval. */
  heartbeatIntervalSeconds: number;
  dataDir: string;
  logLevel: LogLevel;
  /** Which records are synchronised (jobs/classic.ts). "core" unless config.json says "full". */
  syncScope: "core" | "full";
}

type Env = Record<string, string | undefined>;

export function defaultDataDir(env: Env = process.env, platform: string = process.platform): string {
  if (env.QTC_DATA_DIR) return env.QTC_DATA_DIR;
  if (platform === "win32" && env.APPDATA) return join(env.APPDATA, "QuickAppTallyConnector");
  return join(homedir(), ".quickapp-tally-connector");
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function parseUrl(value: string, field: string): URL {
  try {
    return new URL(value);
  } catch {
    throw new AgentError("invalid_config", `${field} is not a valid URL`);
  }
}

function intInRange(value: unknown, fallback: number, min: number, max: number, field: string): number {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new AgentError("invalid_config", `${field} must be a whole number between ${min} and ${max}`);
  }
  return parsed;
}

const text = (value: unknown, max: number): string | null => {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed ? trimmed.slice(0, max) : null;
};

/**
 * Builds the validated TallyPrime settings only. Defaults to http://localhost:9000.
 * Needs no QuickApp/Supabase settings, so local diagnostics (probe) can use it alone.
 */
export function resolveTallyConfig(file: Record<string, unknown> = {}, env: Env = process.env): TallyConfig {
  const pick = (envName: string, key: string): unknown => env[envName] ?? file[key];
  const tallyPort = intInRange(pick("QTC_TALLY_PORT", "tallyPort"), 9000, 1, 65535, "tallyPort");
  const tallyUrlRaw = String(pick("QTC_TALLY_URL", "tallyUrl") ?? `http://localhost:${tallyPort}`).trim().replace(/\/+$/, "");
  const tallyUrl = parseUrl(tallyUrlRaw, "tallyUrl");
  // Accounting data is only ever read from TallyPrime on this machine.
  if (tallyUrl.protocol !== "http:" || !LOOPBACK.has(tallyUrl.hostname)) {
    throw new AgentError("invalid_config", "tallyUrl must be an http://localhost address");
  }
  return {
    tallyUrl: tallyUrlRaw,
    tallyPort: Number(tallyUrl.port || tallyPort),
    tallyCompanyName: text(pick("QTC_TALLY_COMPANY", "tallyCompanyName"), 200),
    tallyTimeoutMs: intInRange(pick("QTC_TALLY_TIMEOUT_MS", "tallyTimeoutMs"), 10_000, 500, 600_000, "tallyTimeoutMs"),
    tallyExportTimeoutMs: intInRange(
      pick("QTC_TALLY_EXPORT_TIMEOUT_MS", "tallyExportTimeoutMs"), 120_000, 500, 1_800_000, "tallyExportTimeoutMs",
    ),
  };
}

/** Builds a validated configuration from a parsed config file and the environment. */
export function resolveConfig(file: Record<string, unknown> = {}, env: Env = process.env): AgentConfig {
  const pick = (envName: string, key: string): unknown => env[envName] ?? file[key];

  const supabaseUrlRaw = String(pick("QTC_SUPABASE_URL", "supabaseUrl") ?? "").trim().replace(/\/+$/, "");
  if (!supabaseUrlRaw) {
    throw new AgentError("invalid_config", "supabaseUrl is required (config.json or QTC_SUPABASE_URL)");
  }
  const supabaseUrl = parseUrl(supabaseUrlRaw, "supabaseUrl");
  // The device token travels in a header: refuse cleartext transport except to a local test backend.
  if (supabaseUrl.protocol !== "https:" && !(supabaseUrl.protocol === "http:" && LOOPBACK.has(supabaseUrl.hostname))) {
    throw new AgentError("invalid_config", "supabaseUrl must use https");
  }

  const tally = resolveTallyConfig(file, env);

  const logLevel = String(pick("QTC_LOG_LEVEL", "logLevel") ?? "info") as LogLevel;
  if (!["debug", "info", "warn", "error"].includes(logLevel)) {
    throw new AgentError("invalid_config", "logLevel must be debug, info, warn or error");
  }

  const syncScope = String(pick("QTC_SYNC_SCOPE", "syncScope") ?? "core");
  if (syncScope !== "core" && syncScope !== "full") {
    throw new AgentError("invalid_config", "syncScope must be core or full");
  }

  return {
    ...tally,
    supabaseUrl: supabaseUrlRaw,
    apiKey: text(pick("QTC_SUPABASE_ANON_KEY", "apiKey"), 4000),
    agentName: text(pick("QTC_AGENT_NAME", "agentName"), 120) ?? DEFAULT_AGENT_NAME,
    agentVersion: AGENT_VERSION,
    apiTimeoutMs: intInRange(pick("QTC_API_TIMEOUT_MS", "apiTimeoutMs"), 30_000, 500, 600_000, "apiTimeoutMs"),
    heartbeatIntervalSeconds: intInRange(
      pick("QTC_HEARTBEAT_SECONDS", "heartbeatIntervalSeconds"), 30, 5, 3600, "heartbeatIntervalSeconds",
    ),
    dataDir: text(pick("QTC_DATA_DIR", "dataDir"), 1000) ?? defaultDataDir(env),
    logLevel,
    syncScope,
  };
}

export function configFilePath(env: Env = process.env): string {
  return join(defaultDataDir(env), "config.json");
}

/** Parsed <dataDir>/config.json, or {} when there is none. */
export function readConfigFile(env: Env = process.env): Record<string, unknown> {
  const path = configFilePath(env);
  if (!existsSync(path)) return {};
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    throw new Error("not an object");
  } catch {
    throw new AgentError("invalid_config", `${path} is not valid JSON`);
  }
}

/**
 * Merges `patch` into <dataDir>/config.json and returns the stored object.
 * Keys the caller does not mention are kept; a null value removes a key.
 * The file holds settings only: never put a credential in it.
 */
export function writeConfigFile(patch: Record<string, unknown>, env: Env = process.env): Record<string, unknown> {
  const next = { ...readConfigFile(env) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined) delete next[key];
    else next[key] = value;
  }
  const path = configFilePath(env);
  mkdirSync(defaultDataDir(env), { recursive: true });
  writeFileSync(`${path}.tmp`, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  renameSync(`${path}.tmp`, path);
  return next;
}

/**
 * TallyPrime settings from <dataDir>/config.json (if present) and the environment.
 * Requires no QuickApp/Supabase settings and writes nothing to disk.
 */
export function loadTallyConfig(env: Env = process.env): TallyConfig {
  return resolveTallyConfig(readConfigFile(env), env);
}

/** Reads <dataDir>/config.json (if present) and applies environment overrides. */
export function loadConfig(env: Env = process.env): AgentConfig {
  const file = readConfigFile(env);
  const config = resolveConfig(file, env);
  mkdirSync(config.dataDir, { recursive: true });
  return config;
}
