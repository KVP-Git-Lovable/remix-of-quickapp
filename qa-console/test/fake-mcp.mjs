// A stand-in for TestSprite's server program, for the tests: it speaks the same
// protocol on standard input and output and answers the tools the console uses.
// It never reaches the internet. What it was asked is written to FAKE_MCP_LOG.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

const key = process.env.API_KEY ?? "";
const log = (entry) => { if (process.env.FAKE_MCP_LOG) appendFileSync(process.env.FAKE_MCP_LOG, `${JSON.stringify(entry)}\n`); };
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const text = (value) => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }] });

function call(name, args) {
  log({ tool: name, args, hasKey: key.length > 0, mode: process.env.EXECUTION_TYPE ?? "" });
  // Like the real program, it writes its progress beside its answers. The key in it must never be shown.
  process.stderr.write(`[testsprite-mcp] ${name} started with key ${key}\n`);
  if (name === "testsprite_check_account_info") {
    return text({ firstName: "Test", lastName: "Person", emailAddress: "person@example.invalid", subPlan: "Free", credits: 127.8 });
  }
  if (name === "testsprite_generate_code_and_execute") {
    if (process.env.FAKE_MCP_FAIL) return { isError: true, content: [{ type: "text", text: `Failed to generate and execute tests: no credits for key ${key}\n    at somewhere` }] };
    const plan = JSON.parse(readFileSync(join(args.projectPath, "testsprite_tests", "testsprite_frontend_test_plan.json"), "utf8"));
    const chosen = plan.filter((item) => args.testIds.includes(item.id));
    const results = chosen.map((item, index) => ({
      projectId: "p1", testId: `t-${item.id}`, title: `${item.id}-${item.title}`,
      testStatus: index === 0 ? "PASSED" : index === 1 ? "FAILED" : "TIMEOUT",
      testError: index === 1 ? "The list stayed empty after signing in as tester@example.invalid" : "",
      code: "password = 'hunter2-test'", portalUrl: `https://www.testsprite.com/dashboard/mcp/tests/p1/t-${item.id}`,
    }));
    const file = join(args.projectPath, "testsprite_tests", "tmp", "test_results.json");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(results, null, 2));
    return text({
      status: "completed", projectId: "p1", totalTests: results.length,
      testResults: results.map((result, index) => ({ testCaseId: chosen[index].id, testId: result.testId, title: chosen[index].title, testStatus: result.testStatus, testResultUrl: result.portalUrl })),
    });
  }
  if (name === "testsprite_generate_standardized_prd") {
    const tmp = join(args.projectPath, "testsprite_tests", "tmp");
    const summary = readFileSync(join(tmp, "code_summary.yaml"), "utf8");
    const description = readFileSync(join(tmp, "prd_files", "feature-description.md"), "utf8");
    writeFileSync(join(args.projectPath, "testsprite_tests", "standard_prd.json"), JSON.stringify({ summary, description }));
    return text({ next_action: [] });
  }
  if (name === "testsprite_generate_frontend_test_plan") {
    const prd = JSON.parse(readFileSync(join(args.projectPath, "testsprite_tests", "standard_prd.json"), "utf8"));
    writeFileSync(join(args.projectPath, "testsprite_tests", "testsprite_frontend_test_plan.json"), JSON.stringify([
      { id: "TC001", title: "Written from the description", description: prd.description.split("\n")[2] ?? "", category: "New feature", priority: "High", steps: [{ type: "assertion", description: "Verify it" }] },
    ]));
    return text({ next_action: [] });
  }
  return { isError: true, content: [{ type: "text", text: `Unknown tool: ${name}` }] };
}

createInterface({ input: process.stdin }).on("line", (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.method === "initialize") send({ id: message.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "0" } } });
  else if (message.method === "tools/call") send({ id: message.id, result: call(message.params.name, message.params.arguments ?? {}) });
  else if (message.id !== undefined) send({ id: message.id, error: { code: -32601, message: "Unknown method" } });
}).on("close", () => process.exit(0));
