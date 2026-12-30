// Which Claude model does which job: the settings, their defaults, and what reaches the command line.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modelArgs } from "../src/core/claude.ts";
import { DEFAULT_SETTINGS, normalise } from "../src/core/settings.ts";
import { validateSettings } from "../src/shared/validate.ts";

test("the defaults are what ran before there was a setting", () => {
  assert.deepEqual(
    [DEFAULT_SETTINGS.modelPlan, DEFAULT_SETTINGS.modelTest, DEFAULT_SETTINGS.modelRepair, DEFAULT_SETTINGS.modelFix],
    ["sonnet", "sonnet", "sonnet", "fable"],
  );
  // Settings saved before the models existed get the defaults.
  const old = normalise({ projectFolder: "C:/p", mainBranch: "main", devBranch: "", remote: "origin", backupFolder: "" });
  assert.equal(old.modelTest, "sonnet");
  assert.equal(old.modelFix, "fable");
});

test("only a known model is kept; anything else leaves the setting as it was", () => {
  const base = { ...DEFAULT_SETTINGS, modelTest: "haiku" };
  assert.equal(normalise({ modelTest: "opus" }, base).modelTest, "opus");
  assert.equal(normalise({ modelTest: "" }, base).modelTest, "");
  for (const wrong of ["gpt", "sonnet; rm -rf /", "--dangerously-skip-permissions", 7, null, "SONNET"]) {
    assert.equal(normalise({ modelTest: wrong }, base).modelTest, "haiku", String(wrong));
  }
  const checked = validateSettings({ modelPlan: "fable", modelFix: "opus" });
  assert.equal(checked.ok, true);
});

test("a named model becomes --model; no name, or a name that is not plain, adds nothing", () => {
  assert.deepEqual(modelArgs("sonnet"), ["--model", "sonnet"]);
  assert.deepEqual(modelArgs("claude-sonnet-5-6"), ["--model", "claude-sonnet-5-6"]);
  assert.deepEqual(modelArgs(""), []);
  assert.deepEqual(modelArgs("--agent x"), []);
  assert.deepEqual(modelArgs("a b"), []);
});
