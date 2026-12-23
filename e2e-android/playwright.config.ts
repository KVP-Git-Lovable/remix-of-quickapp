import { defineConfig } from "@playwright/test";

// Tests of the ANDROID app in an emulator (.github/workflows/android.yml).
// The app is the debug build of android/, prepared by
// scripts/qa/android-test-config.mjs to load the browser-test build from this
// machine instead of the published app. The emulator reaches this machine's
// test server and local Supabase through "adb reverse", so inside the
// emulator they are 127.0.0.1 as well. Saves are real, in the throwaway local
// database only. See docs/QA_PIPELINE.md.
const PORT = 8090;

export default defineConfig({
  testDir: ".",
  testMatch: "**/*.spec.ts",
  globalSetup: "../e2e/global-setup.ts",
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 240_000,
  expect: { timeout: 30_000 },
  reporter: [
    ["list"],
    ["github"],
    ["json", { outputFile: "../test-results/android-results.json" }],
    ["html", { outputFolder: "../playwright-report-android", open: "never" }],
  ],
  outputDir: "../test-results/android",
  webServer: {
    command: `npx vite preview --outDir dist-e2e --port ${PORT} --strictPort --host 127.0.0.1`,
    cwd: "..",
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
