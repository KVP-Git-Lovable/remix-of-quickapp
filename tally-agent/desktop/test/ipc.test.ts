// IPC handlers: who may call them, what they accept, and what they return.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JOB_ID, PAIRING_CODE, TOKEN } from "../../test/helpers.ts";
import { registerIpc } from "../src/main/ipc.ts";
import { isTrustedSender, type IpcEventLike } from "../src/main/security.ts";
import { CHANNELS, EVENTS } from "../src/shared/ipc.ts";
import { FakeIpcMain, setupDesktop, trustedEvent, until, WINDOW_ID } from "./helpers.ts";

async function setupIpc(options: Parameters<typeof setupDesktop>[0] = {}) {
  const context = setupDesktop(options);
  await context.controller.init();
  const ipc = new FakeIpcMain();
  const unregister = registerIpc(ipc, context.controller, (event) => isTrustedSender(event, WINDOW_ID));
  return { ...context, ipc, unregister };
}

const PAIR = { pairingCode: PAIRING_CODE, agentName: "Accounts PC", supabaseUrl: "https://example.supabase.co" };

test("exactly the documented channels are registered, and they can be removed", async () => {
  const { ipc, unregister } = await setupIpc();
  assert.deepEqual([...ipc.handlers.keys()].sort(), Object.values(CHANNELS).sort());
  unregister();
  assert.equal(ipc.handlers.size, 0);
});

test("requests from anything but the application's own window are refused before they do anything", async () => {
  const { ipc, backend, service, tokenStore } = await setupIpc();
  const untrusted: Array<[string, IpcEventLike]> = [
    ["another window", { sender: { id: WINDOW_ID + 1 }, senderFrame: { url: "app://ui/renderer/index.html", parent: null } }],
    ["a remote page in the window", { sender: { id: WINDOW_ID }, senderFrame: { url: "https://example.com/", parent: null } }],
    ["a look-alike host", { sender: { id: WINDOW_ID }, senderFrame: { url: "app://ui.example.com/renderer/index.html", parent: null } }],
    ["a file page", { sender: { id: WINDOW_ID }, senderFrame: { url: "file:///C:/renderer/index.html", parent: null } }],
    ["an embedded frame", { sender: { id: WINDOW_ID }, senderFrame: { url: "app://ui/renderer/index.html", parent: {} } }],
    ["a frame that no longer exists", { sender: { id: WINDOW_ID }, senderFrame: null }],
  ];
  for (const [what, event] of untrusted) {
    for (const channel of Object.values(CHANNELS)) {
      await assert.rejects(ipc.invoke(channel, PAIR, event), /Request refused/, `${what} -> ${channel}`);
    }
  }
  assert.equal(backend.calls.length, 0);
  assert.equal(await tokenStore.load(), null);
  assert.equal(service.getSnapshot().paired, false);
});

test("no request is accepted while the application has no window", async () => {
  const context = setupDesktop();
  await context.controller.init();
  const ipc = new FakeIpcMain();
  registerIpc(ipc, context.controller, (event) => isTrustedSender(event, null));
  await assert.rejects(ipc.invoke(CHANNELS.getSnapshot, undefined, trustedEvent()), /Request refused/);
});

test("malformed payloads are refused with a reason and never reach the agent", async () => {
  const { ipc, backend, service } = await setupIpc();
  const bad: unknown[] = [
    undefined, null, "TALLY-AB12CD34EF56", [PAIR],
    { ...PAIR, pairingCode: "nope" },
    { ...PAIR, pairingCode: 12345 },
    { ...PAIR, agentName: "" },
    { ...PAIR, agentName: "x".repeat(121) },
    { ...PAIR, supabaseUrl: "http://example.supabase.co" },
    { ...PAIR, supabaseUrl: "javascript:alert(1)" },
    { ...PAIR, supabaseUrl: "https://user:secret@example.supabase.co" },
    { ...PAIR, extra: true },
    Object.assign(Object.create({ pairingCode: PAIRING_CODE }), { agentName: "x", supabaseUrl: "https://example.supabase.co" }),
  ];
  for (const payload of bad) {
    const result = await ipc.invoke(CHANNELS.pair, payload);
    assert.equal(result.ok, false, JSON.stringify(payload));
    assert.equal(result.code, "invalid_request");
    assert.equal(typeof result.message, "string");
  }
  for (const payload of [null, "x", { tallyPort: 0 }, { tallyPort: "9000; rm" }, { autoStartAgent: "yes" }, { unknown: 1 }, { agentName: "\u0000" }]) {
    const result = await ipc.invoke(CHANNELS.saveSettings, payload);
    assert.equal(result.ok === false && result.code, "invalid_request", JSON.stringify(payload));
  }
  assert.equal(backend.calls.length, 0);
  assert.equal(service.getSnapshot().settings.tallyPort, 9000);
});

test("pairing flow over IPC: the code goes in, only ok comes out, and the credential never crosses", async () => {
  const { ipc, backend, tokenStore, window, clock } = await setupIpc();
  backend.queue.push({ id: JOB_ID, record_type: "PULL_MASTERS" });

  const before = await ipc.invoke(CHANNELS.getSnapshot);
  assert.equal(before.service.paired, false);

  // The window may send the code with spaces and in lower case; it is normalised before use.
  const result = await ipc.invoke(CHANNELS.pair, { ...PAIR, pairingCode: ` ${PAIRING_CODE.toLowerCase()} ` });
  assert.deepEqual(result, { ok: true });
  assert.equal(await tokenStore.load(), TOKEN);
  assert.equal(backend.callsTo("tally-agent-pair")[0].body.pairing_code, PAIRING_CODE);
  await until(() => clock.sleeps.length === 1, "the first cycle");

  const responses = [
    result,
    await ipc.invoke(CHANNELS.getSnapshot),
    await ipc.invoke(CHANNELS.listActivity),
    await ipc.invoke(CHANNELS.listLogs, 0),
    await ipc.invoke(CHANNELS.testTally),
    await ipc.invoke(CHANNELS.saveSettings, { minimizeToTray: true }),
    await ipc.invoke(CHANNELS.stopAgent),
    await ipc.invoke(CHANNELS.startAgent),
    await ipc.invoke(CHANNELS.dismissWelcome),
  ];
  const crossed = JSON.stringify([responses, window.sent]);
  assert.equal(crossed.includes(TOKEN), false);
  assert.equal(crossed.includes("tally_agent_"), false);
  assert.equal(crossed.includes(PAIRING_CODE), false);
  assert.equal(responses[1].service.paired, true);
  assert.equal(responses[2].length, 1);
  assert.equal(responses[2][0].jobId, JOB_ID);
  assert.equal(responses[4].check.companyName, "Acme Traders");

  assert.deepEqual(await ipc.invoke(CHANNELS.unpair), { ok: true });
  assert.equal(await tokenStore.load(), null);
  assert.equal((await ipc.invoke(CHANNELS.getSnapshot)).service.paired, false);
});

test("the log request tolerates any argument and returns only lines after the given one", async () => {
  const { ipc, logger, service } = await setupIpc();
  await until(() => service.getSnapshot().tallyCheck !== null, "the Tally check made when the application opens");
  logger.info("one");
  logger.info("two");
  const all = await ipc.invoke(CHANNELS.listLogs, 0);
  assert.ok(all.length >= 2);
  for (const junk of [undefined, null, "5", -1, 1.5, { seq: 1 }, Number.NaN]) {
    assert.equal((await ipc.invoke(CHANNELS.listLogs, junk)).length, all.length);
  }
  assert.deepEqual(await ipc.invoke(CHANNELS.listLogs, all.at(-1).seq), []);
});

test("the preload script exposes the same channels as the main process handles, and nothing else", () => {
  const source = readFileSync(join(import.meta.dirname, "..", "src", "preload", "preload.cts"), "utf8");
  const names = [...source.matchAll(/"(qtc:[a-z-]+)"/g)].map((match) => match[1]).sort();
  assert.deepEqual(names, [...Object.values(CHANNELS), ...Object.values(EVENTS)].sort());

  // It loads Electron only, and hands the window one frozen-shape object: never ipcRenderer itself.
  assert.deepEqual([...source.matchAll(/require\(\s*"([^"]+)"\s*\)/g)].map((match) => match[1]), ["electron"]);
  assert.equal(/^\s*import\s/m.test(source), false);
  assert.deepEqual([...source.matchAll(/exposeInMainWorld\(\s*"([^"]+)"\s*,\s*(\w+)\s*\)/g)].map((match) => [match[1], match[2]]), [["qtc", "api"]]);
  assert.equal(/\bipcRenderer\.(send|sendSync|sendToHost|postMessage)\b/.test(source), false);
  assert.equal(/\beval\b|new Function/.test(source), false);
  // Listeners get the payload only, never the event (which carries the sender).
  assert.match(source, /const wrapped = \(_event: unknown, payload: unknown\) => listener\(payload\);/);
});
