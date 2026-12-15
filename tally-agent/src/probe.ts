// `probe`: diagnostics against the local TallyPrime only.
// It takes a TallyClient and nothing else, so it cannot contact QuickApp and
// needs no QuickApp/Supabase configuration, credential or pairing.
import { toAgentError } from "./errors.ts";
import type { TallyClient } from "./tally/client.ts";
import { identifyCompany, listOpenCompanies } from "./tally/company.ts";
import { fetchMasters } from "./tally/masters.ts";
import { COMPANY_COLLECTION, MASTER_COLLECTIONS } from "./tally/schema.ts";

export interface ProbeOptions {
  tally: TallyClient;
  /** Shown in the output so the user can see which endpoint was tested. */
  url: string;
  companyName?: string | null;
  raw?: boolean;
  print?: (line: string) => void;
}

/** Returns the process exit code: 0 when masters could be read, 1 otherwise. */
export async function runProbe(options: ProbeOptions): Promise<number> {
  const { tally, raw = false } = options;
  const print = options.print ?? ((line: string) => console.log(line));

  print(`TallyPrime endpoint: ${options.url}`);
  const ping = await tally.ping();
  print(`Tally HTTP server: ${ping.reachable ? `reachable (${ping.banner ?? "no banner"})` : `not reachable (${ping.error})`}`);
  if (!ping.reachable) return 1;

  try {
    if (raw) {
      print("\n--- raw company response ---");
      print((await tally.exportRaw(COMPANY_COLLECTION)).slice(0, 4000));
    }
    print(`Open companies: ${JSON.stringify(await listOpenCompanies(tally), null, 2)}`);
  } catch (error) {
    print(`Open companies could not be read: ${toAgentError(error).message}`);
  }

  const company = await identifyCompany(tally, options.companyName);
  print(`Selected company: ${JSON.stringify(company)}`);
  if (company.status !== "connected") return 1;

  if (raw) {
    for (const [key, spec] of Object.entries(MASTER_COLLECTIONS)) {
      print(`\n--- raw ${key} response (first 2000 characters) ---`);
      try { print((await tally.exportRaw(spec, company.name)).slice(0, 2000)); } catch (error) { print(`failed: ${toAgentError(error).message}`); }
    }
  }
  try {
    const snapshot = await fetchMasters(tally, company.name);
    print(`Masters: ${JSON.stringify({ counts: snapshot.counts, complete: snapshot.complete, warnings: snapshot.warnings }, null, 2)}`);
    print(`Sample records: ${JSON.stringify(snapshot.records.slice(0, 5), null, 2)}`);
    return 0;
  } catch (error) {
    print(`Masters could not be read: ${toAgentError(error).message}`);
    return 1;
  }
}
