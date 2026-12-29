// Settings that belong to the application itself, not to one computer.
//
// desktop/app.config.json holds the QuickApp Cloud address this build talks
// to. The build copies it next to the compiled sources, so an installed
// application already knows where QuickApp is and the person pairing it only
// types the pairing code.
import { readFileSync } from "node:fs";
import type { ConfigSource } from "../../../src/service.ts";
import { validateSupabaseUrl } from "../shared/validate.ts";

export interface AppConfig {
  /** "" when this build has no address built in; the pairing screen then asks for it. */
  supabaseUrl: string;
}

/** Reads the built-in settings. A missing or unusable file means "nothing built in", never a guess. */
export function readAppConfig(path: string): AppConfig {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    const raw = parsed !== null && typeof parsed === "object" ? (parsed as Record<string, unknown>).supabaseUrl : undefined;
    const address = validateSupabaseUrl(raw ?? "", true);
    return { supabaseUrl: address.ok ? address.value : "" };
  } catch {
    return { supabaseUrl: "" };
  }
}

/**
 * Uses the built-in address when the settings file does not name one. An
 * address in the settings file wins, which is how a developer points the
 * application at a test backend. The built-in address is never written to the
 * settings file, so a newer build with a different address takes effect.
 */
export function withBuiltInAddress(source: ConfigSource, supabaseUrl: string): ConfigSource {
  if (!supabaseUrl) return source;
  return {
    read: () => {
      const stored = source.read();
      const own = typeof stored.supabaseUrl === "string" && stored.supabaseUrl.trim() !== "";
      return own ? stored : { ...stored, supabaseUrl };
    },
    write: (patch) => source.write(patch),
  };
}
