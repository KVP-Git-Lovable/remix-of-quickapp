// What one start of Claude used: read out of Claude Code's last line, kept in the record, added up.
import assert from "node:assert/strict";
import { test } from "node:test";
import { usageOf, usageText } from "../src/core/claude.ts";
import { claudeSince, remember, type QaRecord } from "../src/core/records.ts";
import { claudeUse } from "../src/main/changes.ts";

const LAST_LINE = {
  type: "result", is_error: false, result: "Done.", num_turns: 14, total_cost_usd: 1.2345,
  usage: { input_tokens: 1_200, cache_creation_input_tokens: 40_000, cache_read_input_tokens: 360_000, output_tokens: 5_200 },
  modelUsage: { "claude-test-model": { inputTokens: 1_200 } },
};

test("the usage is read out of Claude Code's last line", () => {
  const usage = usageOf(LAST_LINE);
  assert.deepEqual(usage, { read: 401_200, fresh: 1_200, stored: 40_000, reread: 360_000, written: 5_200, turns: 14, models: ["claude-test-model"], apiPrice: 1.23 });
  assert.equal(
    usageText(usage),
    "Claude read 401,200 tokens, 360,000 of them a second time, and wrote 5,200, in 14 turns (claude-test-model). At pay-per-use prices the same work is about $1.23; on a subscription that is not a bill.",
  );
});

test("a last line without usage gives none, and nothing is invented", () => {
  assert.equal(usageOf({ type: "result", result: "Done." }), undefined);
  assert.equal(usageOf({ type: "result", usage: { input_tokens: "many", output_tokens: -4 }, total_cost_usd: Number.NaN }), undefined);
  assert.equal(usageText(undefined), "Claude Code did not say what this start used.");
});

test("a start is recorded with what it used, also when it did not finish", () => {
  const done = claudeUse("Playwright's planner", 99, { ok: true, text: "", problem: "", usage: usageOf(LAST_LINE) });
  assert.equal(done.type, "claude_use");
  assert.match(done.text, /^Playwright's planner worked 1 min 39 s\. Claude read 401,200 tokens/);
  assert.equal(done.data.read, 401_200);
  assert.equal(done.data.finished, true);
  const failed = claudeUse("Claude Code, try 2 at a fix", 21, { ok: false, text: "", problem: "Stopped." });
  assert.equal(failed.text, "Claude Code, try 2 at a fix worked 21 s. Claude Code did not say what this start used.");
  assert.equal(failed.data.finished, false);
  assert.equal(failed.data.read, undefined);
});

test("the starts of the last days are added up from the record", () => {
  const record = (seq: number, at: string, data: Record<string, unknown>): QaRecord =>
    ({ seq, at, type: "claude_use", checkId: "", caseId: "", text: "", data }) as unknown as QaRecord;
  const memory = remember([
    record(1, "2026-12-01T10:00:00.000Z", { read: 900_000, written: 9_000, apiPrice: 3 }),
    record(2, "2026-12-28T10:00:00.000Z", { read: 400_000, written: 5_000, apiPrice: 1.2 }),
    record(3, "2026-12-29T10:00:00.000Z", { read: 100_000, written: 1_000, apiPrice: 0.35 }),
    record(4, "2026-12-29T11:00:00.000Z", { finished: false }),
  ]);
  assert.deepEqual(claudeSince(memory, new Date("2026-12-23T00:00:00.000Z")), { starts: 3, read: 500_000, written: 6_000, apiPrice: 1.55 });
  assert.deepEqual(claudeSince(memory, new Date("2027-01-01T00:00:00.000Z")), { starts: 0, read: 0, written: 0, apiPrice: 0 });
});
