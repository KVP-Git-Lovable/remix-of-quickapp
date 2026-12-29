// PULL_MASTERS: read masters from TallyPrime, deliver them in batches,
// acknowledge the job.
//
// Rules this module enforces:
//   * the job is reported as synced only after the backend confirms it;
//   * an empty or failed read from Tally is reported as a failed attempt,
//     never as an (empty) success;
//   * snapshot_complete is sent as true only when the full snapshot was read,
//     validated, and the same company was still open afterwards;
//   * if the backend says the job is no longer ours, the agent stops at once.
import type { AgentJob, BackendClient, MasterRecord } from "../apiClient.ts";
import { AgentError, isAuthError, toAgentError } from "../errors.ts";
import type { Logger } from "../logger.ts";
import type { TallyClient } from "../tally/client.ts";
import { assertSameCompany } from "../tally/company.ts";
import { fetchMasters, type MasterSnapshot } from "../tally/masters.ts";

export const MAX_BATCH_RECORDS = 500;
/** The endpoint rejects bodies over 2 MB; stay well under it. */
export const MAX_BATCH_BYTES = 1_500_000;

export interface JobContext {
  backend: BackendClient;
  tally: TallyClient;
  logger: Logger;
  company: { guid: string; name: string };
  preferredCompanyName?: string | null;
}

export type JobOutcome =
  | { status: "synced"; recordsSent: number; recordsAccepted: number; recordsRejected: number; snapshotComplete: boolean; warnings: string[]; /** Shown with the job in the sync history. */ note?: string | null }
  | { status: "failed"; error: string; willRetry: boolean }
  /** The backend no longer considers this job ours (finished elsewhere, released or expired). Nothing more to do. */
  | { status: "abandoned"; reason: string };

/** Splits records into batches that respect both the record and the size limit. */
export function splitIntoBatches(records: MasterRecord[], maxRecords = MAX_BATCH_RECORDS, maxBytes = MAX_BATCH_BYTES): MasterRecord[][] {
  const batches: MasterRecord[][] = [];
  let current: MasterRecord[] = [];
  let bytes = 0;
  for (const record of records) {
    const size = Buffer.byteLength(JSON.stringify(record), "utf8") + 1;
    if (current.length > 0 && (current.length >= maxRecords || bytes + size > maxBytes)) {
      batches.push(current);
      current = [];
      bytes = 0;
    }
    current.push(record);
    bytes += size;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

const NOT_OURS = new Set(["job_not_claimed"]);

async function reportFailure(context: JobContext, job: AgentJob, error: AgentError): Promise<JobOutcome> {
  try {
    const result = await context.backend.ackFailed({
      jobId: job.id,
      errorMessage: error.message,
      retryable: error.retryable,
      companyGuid: null,
    });
    return { status: "failed", error: error.message, willRetry: result.jobStatus === "pending" };
  } catch (raw) {
    const ackError = toAgentError(raw);
    if (isAuthError(ackError)) throw ackError;
    if (NOT_OURS.has(ackError.code)) return { status: "abandoned", reason: ackError.message };
    // The failure could not be reported; the job lease will expire and the backend will hand it out again.
    context.logger.warn("Could not report the failed job", { job_id: job.id, code: ackError.code, error: ackError.message });
    return { status: "failed", error: error.message, willRetry: true };
  }
}

export async function runPullMasters(job: AgentJob, context: JobContext): Promise<JobOutcome> {
  const { backend, tally, logger, company } = context;

  // 1. Read from Tally. Nothing has been sent yet, so any failure is a clean failed attempt.
  let snapshot: MasterSnapshot;
  try {
    snapshot = await fetchMasters(tally, company.name);
    if (snapshot.records.length === 0) {
      throw new AgentError("tally_incomplete_data", "TallyPrime returned no masters", { retryable: true });
    }
    await assertSameCompany(tally, company.guid, context.preferredCompanyName);
  } catch (raw) {
    const error = toAgentError(raw, "tally_error");
    logger.warn("Pull Masters could not read from TallyPrime", { job_id: job.id, code: error.code, error: error.message });
    return reportFailure(context, job, error);
  }

  // 2. Deliver. Everything except the last batch goes as an intermediate batch.
  const batches = splitIntoBatches(snapshot.records);
  const last = batches[batches.length - 1];
  let accepted = 0;
  let rejected = 0;
  try {
    for (let index = 0; index < batches.length - 1; index += 1) {
      const result = await backend.submitRecords(job.id, company.guid, batches[index]);
      accepted += result.cached;
      rejected += result.rejected;
      logger.debug("Delivered a batch of masters", { job_id: job.id, batch: index + 1, of: batches.length, cached: result.cached });
    }

    // 3. Finish. A snapshot with rejected records is not a validated complete snapshot.
    const snapshotComplete = snapshot.complete && rejected === 0;
    const result = await backend.ackSynced({
      jobId: job.id,
      companyGuid: company.guid,
      records: last,
      snapshotComplete,
      summary: {
        company_guid: company.guid,
        counts: snapshot.counts,
        warnings: snapshot.warnings.slice(0, 20),
        batches: batches.length,
        snapshot_complete: snapshotComplete,
      },
    });
    accepted += result.cached;
    rejected += result.rejected;
    // The backend's running total must equal what it accepted from us.
    if (result.recordsReceived !== accepted) {
      logger.warn("The backend's record count differs from the agent's", {
        job_id: job.id, backend: result.recordsReceived, agent: accepted,
      });
    }
    return {
      status: "synced",
      recordsSent: snapshot.records.length,
      recordsAccepted: accepted,
      recordsRejected: rejected,
      snapshotComplete,
      warnings: snapshot.warnings,
    };
  } catch (raw) {
    const error = toAgentError(raw, "delivery_error");
    if (isAuthError(error)) throw error;
    if (NOT_OURS.has(error.code)) {
      logger.warn("The job is no longer assigned to this agent; stopping", { job_id: job.id });
      return { status: "abandoned", reason: error.message };
    }
    logger.warn("Pull Masters could not be delivered", { job_id: job.id, code: error.code, error: error.message });
    // If the final acknowledgement was lost in transit the job may already be
    // synced; the failure report is then refused as "not claimed" (abandoned).
    return reportFailure(context, job, error);
  }
}
