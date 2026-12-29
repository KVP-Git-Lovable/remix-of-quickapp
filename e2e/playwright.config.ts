import { defineConfig, devices } from "@playwright/test";

// Browser tests against the app built for tests (npm run e2e:build, folder
// dist-e2e) and the LOCAL Supabase that npm run e2e:start prepared. Saves are
// real here, but only in that throwaway local database. Every request to any
// other address is blocked (e2e/fixtures.ts). See docs/QA_PIPELINE.md.
const PORT = 8090;

export default defineConfig({
  testDir: ".",
  testMatch: "**/*.spec.ts",
  globalSetup: "./global-setup.ts",
  // One shared database: tests run one after another.
  workers: 1,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI
    ? [
        ["list"],
        ["github"],
        ["json", { outputFile: "../test-results/e2e-results.json" }],
        ["junit", { outputFile: "../test-results/e2e-junit.xml" }],
        ["html", { outputFolder: "../playwright-report", open: "never" }],
      ]
    : [["list"], ["html", { outputFolder: "../playwright-report", open: "never" }]],
  outputDir: "../test-results/e2e",
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    serviceWorkers: "block",
    // The app asks for the location (attendance, new retailers): a fixed test place.
    geolocation: { latitude: 12.9716, longitude: 77.5946 },
    // ...and for the camera (attendance photo): Chromium's built-in test picture.
    permissions: ["geolocation", "camera"],
    launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] },
    locale: "en-IN",
    timezoneId: "Asia/Kolkata",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Pixel 7"], browserName: "chromium" } }],
  webServer: {
    command: `npx vite preview --outDir dist-e2e --port ${PORT} --strictPort --host 127.0.0.1`,
    cwd: "..",
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
