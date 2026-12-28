// The boundary between the window and the main process: channel names, who may
// call, what a request may contain, and what the controller shows.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createRunner } from "../src/core/exec.ts";
import { ConsoleController, type ControllerPorts } from "../src/main/controller.ts";
import { registerIpc, type IpcMainLike } from "../src/main/ipc.ts";
import { isTrustedSender, resolveAsset, type IpcEventLike } from "../src/main/security.ts";
import { CHANNELS, EVENTS } from "../src/shared/ipc.ts";
import { validateAnswer, validateDecide, validateEvidence, validateExport, validatePush, validateSearch, validateSettings } from "../src/shared/validate.ts";
import { idOf, rig } from "./fakes.ts";
import { git, makeRepository, remove, tempDir, write } from "./helpers.ts";

const preload = readFileSync(join(import.meta.dirname, "..", "src", "preload", "preload.cts"), "utf8");

export function ports(dataFolder: string, projectFolder: string, extra: Partial<ControllerPorts> = {}): ControllerPorts & { sent: unknown[] } {
  const sent: unknown[] = [];
  const secrets: string[] = [];
  return {
    app: { name: "QuickApp QA Console", version: "0.0.0", packaged: false },
    dataFolder, defaultProjectFolder: projectFolder, runner: createRunner(() => secrets), secrets,
    send: (_channel, payload) => { sent.push(payload); },
    pickFolder: async () => null,
    saveFile: async () => null,
    sent,
    ...extra,
  };
}

test("the preload script names exactly the channels of the contract", () => {
  for (const [name, channel] of [...Object.entries(CHANNELS), ...Object.entries(EVENTS)]) {
    assert.ok(preload.includes(`${name}: "${channel}"`), `${name} is missing from the preload script`);
  }
  const inPreload = [...preload.matchAll(/"(qac:[a-z-]+)"/g)].map((match) => match[1]).sort();
  assert.deepEqual(inPreload, [...Object.values(CHANNELS), ...Object.values(EVENTS)].sort());
});

test("only the console's own page may send a request", () => {
  const own = (url: string, parent: unknown = null, id = 7): IpcEventLike => ({ sender: { id }, senderFrame: { url, parent } });
  assert.ok(isTrustedSender(own("app://ui/renderer/index.html"), 7));
  assert.ok(!isTrustedSender(own("https://example.com/"), 7));
  assert.ok(!isTrustedSender(own("app://ui/renderer/index.html", {}), 7), "a frame inside the page");
  assert.ok(!isTrustedSender(own("app://ui/renderer/index.html", null, 8), 7), "another window");
  assert.ok(!isTrustedSender(own("app://ui/renderer/index.html"), null));
  assert.equal(resolveAsset("C:\\app", "app://ui/renderer/../main/main.js"), null);
  assert.equal(resolveAsset("C:\\app", "app://ui/core/git.js"), null, "only the window's own folders are served");
  assert.ok(resolveAsset("C:\\app", "app://ui/renderer/cases.js"));

  // What is kept of a failed run is served from the console's own folder only: pictures and the video, never the trace or another file.
  const evidence = "C:\\data\\evidence";
  assert.deepEqual(resolveAsset("C:\\app", "app://ui/evidence/check-1-all/pw-0123456789ab/screenshot-1.png", evidence), { path: "C:\\data\\evidence\\check-1-all\\pw-0123456789ab\\screenshot-1.png", contentType: "image/png" });
  assert.equal(resolveAsset("C:\\app", "app://ui/evidence/check-1-all/pw-0123456789ab/video.webm", evidence)!.contentType, "video/webm");
  for (const address of [
    "app://ui/evidence/check-1-all/pw-0123456789ab/trace.zip", "app://ui/evidence/check-1-all/pw-0123456789ab/page.html", "app://ui/evidence/check-1-all/screenshot-1.png",
    "app://ui/evidence/check-1-all/../screenshot-1.png", "app://ui/evidence/check-1-all/%2e%2e/screenshot-1.png", "app://ui/evidence/a/b/c/screenshot-1.png", "app://ui/evidence/check-1-all/pw-1/..%5C..%5Csecret.png",
  ]) assert.equal(resolveAsset("C:\\app", address, evidence), null, address);
  assert.equal(resolveAsset("C:\\app", "app://ui/evidence/check-1-all/pw-0123456789ab/screenshot-1.png"), null, "nothing is served while no evidence folder is known");
});

test("a request from an untrusted sender is refused before it is read", async () => {
  const handlers = new Map<string, (event: IpcEventLike, payload?: unknown) => unknown>();
  const ipcMain: IpcMainLike = { handle: (channel, listener) => { handlers.set(channel, listener); }, removeHandler: (channel) => { handlers.delete(channel); } };
  const data = tempDir();
  try {
    const controller = new ConsoleController(ports(data, ""));
    let trusted = false;
    const remove = registerIpc(ipcMain, controller, () => trusted);
    assert.deepEqual([...handlers.keys()].sort(), Object.values(CHANNELS).sort());
    const event: IpcEventLike = { sender: { id: 1 }, senderFrame: null };
    assert.throws(() => handlers.get(CHANNELS.getSnapshot)!(event), /refused/);
    trusted = true;
    assert.equal((handlers.get(CHANNELS.getSnapshot)!(event) as { cases: unknown[] }).cases.length, 0);
    assert.deepEqual(await handlers.get(CHANNELS.decide)!(event, { caseId: "../x", decision: "approve" }), { ok: false, message: "The test is not known." });
    assert.deepEqual(await handlers.get(CHANNELS.chooseFolder)!(event, "everything"), { ok: false, message: "Unknown folder kind." });
    assert.equal((await handlers.get(CHANNELS.openEvidence)!(event, { caseId: "pw-1", what: "C:\\Windows\\System32\\cmd.exe" }) as { ok: boolean }).ok, false, "only the trace, the video or the folder of a known test can be opened");
    assert.equal((await handlers.get(CHANNELS.openEvidence)!(event, { caseId: "pw-1", what: "folder" }) as { ok: boolean }).ok, false, "a test without a failed run has nothing to open");
    remove();
    assert.equal(handlers.size, 0);
    controller.dispose();
  } finally {
    remove(data);
  }
});

test("requests are rebuilt from checked parts", () => {
  assert.deepEqual(validateDecide({ caseId: "pw-0123456789ab", decision: "ignore", note: "  known  ", extra: 1 }), { ok: true, value: { caseId: "pw-0123456789ab", decision: "ignore", note: "known" } });
  assert.equal(validateDecide({ caseId: "pw-0123456789ab", decision: "repair" }).ok, true, "Test is wrong");
  assert.equal(validateDecide({ caseId: "pw-0123456789ab", decision: "delete" }).ok, false);
  assert.equal(validateDecide("pw-0123456789ab").ok, false);
  assert.deepEqual(validateAnswer({ option: "continue" }), { ok: true, value: { option: "continue", text: "", short: "", picked: [] } });
  assert.deepEqual(validateAnswer({ option: "approve", text: " Collect a payment ", short: " payments ", picked: ["s1-1", "s2-3"], more: 1 }), { ok: true, value: { option: "approve", text: "Collect a payment", short: "payments", picked: ["s1-1", "s2-3"] } });
  assert.equal(validateAnswer({ option: "approve", picked: ["s1-1", "../x"] }).ok, false);
  assert.equal(validateAnswer({ option: "approve", picked: "s1-1" }).ok, false);
  assert.equal(validateAnswer({ option: "generate", short: "x".repeat(101) }).ok, false);
  assert.deepEqual(validateEvidence({ caseId: "pw-0123456789ab", what: "trace", path: "C:\\x" }), { ok: true, value: { caseId: "pw-0123456789ab", what: "trace" } });
  assert.equal(validateEvidence({ caseId: "pw-0123456789ab", what: "C:\\Windows" }).ok, false);
  assert.equal(validateEvidence({ caseId: "../x", what: "video" }).ok, false);
  assert.equal(validateAnswer({ option: "Continue & more" }).ok, false);
  assert.equal(validateAnswer({ option: "describe", text: "x".repeat(4001) }).ok, false);
  assert.deepEqual(validateSettings({ mainBranch: " main ", unknown: true }), { ok: true, value: { mainBranch: "main" } });
  assert.equal(validateSettings({ mainBranch: 5 }).ok, false);
  assert.deepEqual(validateSearch({ text: "beat", types: ["decision"], limit: 99999 }), { ok: true, value: { text: "beat", types: ["decision"], caseId: "", limit: 2000 } });
  assert.equal(validateSearch({ types: ["DROP TABLE"] }).ok, false);
  assert.equal(validateExport({ format: "exe" }).ok, false);
  assert.equal(validateExport({ format: "csv" }).ok, true);
  assert.deepEqual(validatePush({ head: "abc1234", confirmDeclined: "yes" }), { ok: true, value: { head: "abc1234", confirmDeclined: false } });
  assert.equal(validatePush({ head: "HEAD; rm" }).ok, false);
});

test("the console shows the tests and the state of the project folder", async () => {
  const { root, work } = makeRepository();
  const data = join(root, "data");
  try {
    write(work, "src/lib/tax.ts", "export const tax = 18;\n");
    git(work, "add", "-A");
    git(work, "commit", "--quiet", "-m", "Tax");
    write(work, "src/lib/money.ts", "export const money = 2;\n");
    write(work, "test-results/x/trace.zip", "what Playwright left behind\n");
    write(work, "e2e/plans/payments.draft.md", "# a plan nobody approved yet\n");

    const all = rig(data, work);
    const controller = all.controller;
    controller.settings = { ...controller.settings, mainBranch: "main" };
    await controller.refresh(true, true);
    const snapshot = controller.getSnapshot();
    assert.equal(snapshot.project.ok, true, snapshot.project.problem);
    assert.deepEqual([snapshot.project.branch, snapshot.project.devBranch, snapshot.project.mainBranch], ["dev", "dev", "main"]);
    assert.equal(snapshot.project.ahead, 1);
    assert.equal(snapshot.project.behind, 0);
    assert.deepEqual(snapshot.project.uncommitted, ["src/lib/money.ts"], "what Playwright and the planner leave behind does not count as a change of the app");
    assert.deepEqual(snapshot.cases.map((item) => [item.id, item.title, item.file, item.status]), [
      [idOf(all, "a sales rep signs in"), "a sales rep signs in", "e2e/auth.spec.ts", "not_run"],
      [idOf(all, "a beat is listed"), "a beat is listed", "e2e/beats.spec.ts", "not_run"],
      [idOf(all, "an empty cart cannot be ordered"), "an empty cart cannot be ordered", "e2e/cart.spec.ts", "not_run"],
      [idOf(all, "a signed-in sales rep"), "a signed-in sales rep", "e2e/seed.spec.ts", "not_run"],
    ]);
    assert.deepEqual(snapshot.cases[1].pages, ["/my-beats"]);
    assert.deepEqual([snapshot.tools.docker.running, snapshot.tools.playwright.found, snapshot.tools.database.running, snapshot.tools.claude.signedIn], [true, true, false, true]);
    assert.ok(!JSON.stringify(snapshot).toLowerCase().includes("api_key"));

    // On the main branch itself, or on another branch than the development branch, the console says so.
    git(work, "stash", "--quiet", "--include-untracked");
    git(work, "checkout", "--quiet", "main");
    await controller.refresh(false);
    assert.match(controller.project.problem, /is on the main branch/);
    git(work, "checkout", "--quiet", "dev");
    assert.equal((await controller.saveSettings({ devBranch: "feature/x" })).ok, true);
    assert.match(controller.project.problem, /development branch is "feature\/x"/);
    assert.equal((await controller.saveSettings({ devBranch: "bad name" })).ok, false);
    assert.equal((await controller.saveSettings({ projectFolder: data })).ok, false, "a folder that is not the project is refused");
    controller.dispose();
  } finally {
    remove(root);
  }
});

test("changing a setting is recorded, and the record is copied to the backup folder", async () => {
  const { root, work } = makeRepository();
  const data = join(root, "data");
  const copies = join(root, "copies");
  try {
    const now = new Date(2026, 11, 24, 10, 0);
    const controller = new ConsoleController(ports(data, work, { now: () => now, pickFolder: async () => root }));
    await controller.saveSettings({ mainBranch: "main" });
    assert.equal(controller.getSnapshot().backup.problem, "No backup folder is chosen yet: the record exists in one place only.");
    assert.equal(controller.backupNow().ok, false);
    assert.equal((await controller.saveSettings({ backupFolder: copies })).ok, false, "the folder must exist");
    assert.equal((await controller.chooseFolder("backup")).ok, true);
    const copy = join(root, "qa-console-records-2026-12-24.jsonl");
    assert.ok(existsSync(copy));
    assert.equal(readFileSync(copy, "utf8"), readFileSync(join(data, "records.jsonl"), "utf8"), "the copy holds every line, the one about itself included");
    const found = controller.searchRecords({ text: "main", types: ["settings"], caseId: "", limit: 10 });
    assert.equal(found.length, 1);
    assert.match(found[0].text, /mainBranch is now "main"/);
    assert.equal(controller.getSnapshot().backup.lastFile, copy);
    controller.dispose();
  } finally {
    remove(root);
  }
});
