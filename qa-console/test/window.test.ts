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
import { validateAnswer, validateDecide, validateExport, validatePush, validateSearch, validateSettings } from "../src/shared/validate.ts";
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
    assert.deepEqual(await handlers.get(CHANNELS.decide)!(event, { caseId: "../x", decision: "approve" }), { ok: false, message: "The case is not known." });
    assert.deepEqual(await handlers.get(CHANNELS.chooseFolder)!(event, "everything"), { ok: false, message: "Unknown folder kind." });
    remove();
    assert.equal(handlers.size, 0);
    controller.dispose();
  } finally {
    remove(data);
  }
});

test("requests are rebuilt from checked parts", () => {
  assert.deepEqual(validateDecide({ caseId: "TC012", decision: "ignore", note: "  known  ", extra: 1 }), { ok: true, value: { caseId: "TC012", decision: "ignore", note: "known" } });
  assert.equal(validateDecide({ caseId: "TC012", decision: "delete" }).ok, false);
  assert.equal(validateDecide("TC012").ok, false);
  assert.deepEqual(validateAnswer({ option: "continue" }), { ok: true, value: { option: "continue", text: "", areas: [] } });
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

test("the console shows the cases and the state of the project folder", async () => {
  const { root, work } = makeRepository();
  const data = join(root, "data");
  try {
    write(work, "testsprite_tests/testsprite-mcp-test-report.md", "| TC002 Create a beat | ❌ Failed | The beat was not listed. |\n");
    git(work, "add", "-A");
    git(work, "commit", "--quiet", "-m", "Report");
    write(work, "src/lib/money.ts", "export const money = 2;\n");
    write(work, "testsprite_tests/TC001_x.py", "# generated\n");

    const controller = new ConsoleController(ports(data, work));
    controller.settings = { ...controller.settings, mainBranch: "main" };
    await controller.refresh(true);
    const snapshot = controller.getSnapshot();
    assert.equal(snapshot.project.ok, true, snapshot.project.problem);
    assert.deepEqual([snapshot.project.branch, snapshot.project.devBranch, snapshot.project.mainBranch], ["dev", "dev", "main"]);
    assert.equal(snapshot.project.ahead, 1);
    assert.equal(snapshot.project.behind, 0);
    assert.deepEqual(snapshot.project.uncommitted, ["src/lib/money.ts"], "TestSprite's own files do not count as changes of the app");
    assert.deepEqual(snapshot.cases.map((item) => [item.id, item.status, item.source]), [["TC001", "not_run", "none"], ["TC002", "failed", "report"], ["TC003", "not_run", "none"]]);
    assert.deepEqual(snapshot.cases[1].pages, ["/my-beats", "/create-beat"]);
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
