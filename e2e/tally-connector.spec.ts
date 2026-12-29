import { connectorCall, db, dbInsert, expect, test, user } from "./fixtures";

// The cloud side of the Tally connector, on the local backend: the server
// functions the Windows connector calls, with the live database's queue,
// triggers and rules behind them. No TallyPrime and no connector program is
// involved: the test plays the connector.
test.describe.configure({ mode: "serial" });

test.describe("the Tally connector's cloud side", () => {
  let token = "";
  let agentId = "";
  let ledgerJobId = "";

  test("this cloud is recognised as the classic one, and nothing is given without a credential", async () => {
    const heartbeat = await connectorCall("tally-agent-heartbeat");
    expect(heartbeat.status).toBe(404); // how the connector recognises the classic contract
    expect((await connectorCall("tally-agent-poll")).status).toBe(401);
    expect((await connectorCall("tally-agent-poll", {}, "tally_agent_not-a-real-token")).status).toBe(401);
    const pair = await connectorCall("tally-agent-pair", { pairing_code: "NOSUCHCODE123" });
    expect(pair.status).toBe(401);
    expect(pair.body.code).toBe("invalid_pairing_code");
  });

  test("a pairing code works once, and the token is not kept in the database", async () => {
    const [company] = await db<{ id: string }>("companies?select=id&limit=1");
    const code = `E2E${Date.now().toString(36).toUpperCase()}PAIR`;
    const [agent] = await dbInsert<{ id: string }>("tally_agents", { tenant_id: company.id, agent_name: "E2E connector", pairing_code: code });
    agentId = agent.id;

    const paired = await connectorCall("tally-agent-pair", { pairing_code: code.toLowerCase(), agent_name: "E2E connector", company_name: "E2E Books" });
    expect(paired.status).toBe(200);
    expect(paired.body.kind).toBe("agent_paired");
    token = paired.body.agent_token;
    expect(token).toMatch(/^tally_agent_/);

    const again = await connectorCall("tally-agent-pair", { pairing_code: code });
    expect(again.status).toBe(401);

    const [row] = await db<{ token_hash: string; pairing_code: string | null; status: string }>(`tally_agents?id=eq.${agentId}&select=token_hash,pairing_code,status`);
    expect(row.pairing_code).toBeNull();
    expect(row.status).toBe("online");
    expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.token_hash).not.toContain(token.replace("tally_agent_", ""));
  });

  test("a new retailer reaches the connector as one ledger job, and an acknowledged job is not handed out again", async () => {
    // Clear what the pairing itself queued.
    const first = await connectorCall("tally-agent-poll", { company_name: "E2E Books" }, token);
    expect(first.status).toBe(200);
    expect(first.body.kind).toBe("agent_jobs");

    // A retailer saved in QuickApp (here as a server would save it; the same trigger fires).
    await dbInsert("retailers", {
      user_id: user("rep").id, owner_id: user("rep").id, beat_id: "e2e-beat-1",
      name: "E2E Tally Shop", address: "5 Ledger Lane", phone: "9000000401",
    });

    const poll = await connectorCall("tally-agent-poll", { company_name: "E2E Books" }, token);
    expect(poll.status).toBe(200);
    const ledgers = poll.body.jobs.filter((job: { record_type: string; payload: { name?: string } }) => job.record_type === "LEDGER" && job.payload?.name === "E2E Tally Shop");
    expect(ledgers).toHaveLength(1);
    expect(ledgers[0].direction).toBe("APP_TO_TALLY");
    ledgerJobId = ledgers[0].id;

    // Another connector's token cannot acknowledge it.
    expect((await connectorCall("tally-agent-ack", { job_id: ledgerJobId, status: "synced" }, "tally_agent_someone-else")).status).toBe(401);

    const ack = await connectorCall("tally-agent-ack", { job_id: ledgerJobId, status: "synced", tally_guid: "e2e-guid-1", tally_response: { created: 1 } }, token);
    expect(ack.status).toBe(200);
    const [job] = await db<{ status: string; tally_guid: string }>(`tally_sync_queue?id=eq.${ledgerJobId}&select=status,tally_guid`);
    expect(job).toEqual({ status: "synced", tally_guid: "e2e-guid-1" });

    const after = await connectorCall("tally-agent-poll", { company_name: "E2E Books" }, token);
    expect(after.body.jobs.filter((j: { id: string }) => j.id === ledgerJobId)).toHaveLength(0);
    // And no second ledger job for the same retailer appeared.
    const all = await db<{ id: string }>("tally_sync_queue?record_type=eq.LEDGER&select=id,payload&payload->>name=eq.E2E%20Tally%20Shop");
    expect(all).toHaveLength(1);
  });

  test("a failed job needs a reason", async () => {
    const refused = await connectorCall("tally-agent-ack", { job_id: ledgerJobId, status: "failed" }, token);
    expect(refused.status).toBe(400);
  });
});
