// Identifies the Tally company the agent is working with.
//
// The company's GUID is the stable identity the backend binds the agent to.
// If Tally does not return a GUID, the agent reports "no company" with the
// reason. It never substitutes the name or makes an identifier up.
import { AgentError, toAgentError } from "../errors.ts";
import type { TallyClient } from "./client.ts";
import { COMPANY_COLLECTION } from "./schema.ts";
import { childText } from "./xml.ts";

export interface OpenCompany { name: string; guid: string | null }

/** Why no company could be identified, for code that has to tell the cases apart. */
export type CompanyProblem =
  /** Nothing listens on the Tally port: TallyPrime is closed, or its HTTP server is off. */
  | "tally_unreachable"
  /** TallyPrime is there but does not answer: it is busy or shows a window that waits for someone. */
  | "tally_not_answering"
  | "no_company_open"
  | "configured_company_not_open"
  | "several_companies_open"
  | "tally_error";

export type CompanyIdentity =
  | { status: "connected"; guid: string; name: string; error: null; problem: null }
  | { status: "disconnected" | "no_company" | "error"; guid: null; name: null; error: string; problem: CompanyProblem };

const UNREACHABLE = new Set(["tally_unreachable", "tally_timeout"]);

/** Lists the companies open in TallyPrime. Throws AgentError on transport or Tally errors. */
export async function listOpenCompanies(client: TallyClient): Promise<OpenCompany[]> {
  // A short list: use the short timeout so a TallyPrime that is not answering is reported quickly.
  const objects = await client.exportCollection(COMPANY_COLLECTION, null, { quick: true });
  const companies: OpenCompany[] = [];
  for (const object of objects) {
    if (!object.name) continue;
    const guid = childText(object.node, "GUID");
    companies.push({ name: object.name, guid: guid && guid.length <= 200 ? guid : null });
  }
  return companies;
}

const none = (status: "disconnected" | "no_company" | "error", problem: CompanyProblem, error: string): CompanyIdentity =>
  ({ status, guid: null, name: null, error, problem });

/**
 * Never throws: every failure becomes a status the heartbeat can report.
 * `preferredName` is needed only when more than one company is open.
 */
export async function identifyCompany(client: TallyClient, preferredName?: string | null): Promise<CompanyIdentity> {
  let companies: OpenCompany[];
  try {
    companies = await listOpenCompanies(client);
  } catch (raw) {
    const error = toAgentError(raw);
    // Observed: TallyPrime stops answering while it shows an error window.
    if (error.code === "tally_timeout") return none("disconnected", "tally_not_answering", `${error.message}; it may be busy or waiting for a dialog to be closed`);
    if (UNREACHABLE.has(error.code)) return none("disconnected", "tally_unreachable", error.message);
    return none("error", "tally_error", error.message);
  }

  if (companies.length === 0) return none("no_company", "no_company_open", "No company is open in TallyPrime");

  let selected: OpenCompany | undefined;
  if (preferredName) {
    const wanted = preferredName.trim().toLowerCase();
    selected = companies.find((company) => company.name.trim().toLowerCase() === wanted);
    if (!selected) return none("no_company", "configured_company_not_open", `The configured company "${preferredName}" is not open in TallyPrime`);
  } else if (companies.length === 1) {
    selected = companies[0];
  } else {
    return none("no_company", "several_companies_open", `${companies.length} companies are open in TallyPrime; set tallyCompanyName to choose one`);
  }

  if (!selected.guid) {
    return none("error", "tally_error", "TallyPrime did not return an identifier (GUID) for the open company");
  }
  return { status: "connected", guid: selected.guid, name: selected.name, error: null, problem: null };
}

/** Throws unless the same company (by GUID) is still the one in use. */
export async function assertSameCompany(client: TallyClient, expectedGuid: string, preferredName?: string | null): Promise<void> {
  const now = await identifyCompany(client, preferredName);
  if (now.status !== "connected") {
    throw new AgentError("tally_company_unavailable", now.error, { retryable: true });
  }
  if (now.guid.toLowerCase() !== expectedGuid.toLowerCase()) {
    throw new AgentError("tally_company_changed", "The open Tally company changed while the job was running", { retryable: true });
  }
}
