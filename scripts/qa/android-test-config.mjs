// Prepares the Android project IN A TEST WORKSPACE for the emulator tests
// (.github/workflows/android.yml). The Android app is a shell that loads the
// published web app from its address (capacitor.config.ts, server.url). For a
// test it must load the browser-test build from the runner instead, and it
// must not report to the real Firebase project. This script changes two files
// of the checkout it runs in:
//   capacitor.config.ts                    server.url -> the test server on the
//                                          emulator's own 127.0.0.1 (adb reverse),
//                                          webDir -> dist-e2e
//   android/app/src/main/AndroidManifest.xml   Firebase analytics, crash and
//                                          performance reporting switched off
// It refuses to run outside GitHub Actions unless --here is given, because it
// leaves the checkout changed: never commit its result.
import { readFileSync, writeFileSync } from "node:fs";

const TEST_URL = "http://127.0.0.1:8090";
if (process.env.GITHUB_ACTIONS !== "true" && !process.argv.includes("--here")) {
  console.error("This changes capacitor.config.ts and AndroidManifest.xml of this checkout. It is meant for a GitHub runner; add --here to do it anyway, and do not commit the result.");
  process.exit(2);
}

function change(file, edits) {
  let text = readFileSync(file, "utf8");
  for (const [what, pattern, replacement] of edits) {
    if (!pattern.test(text)) {
      console.error(`${file}: could not find ${what}. The file changed; update scripts/qa/android-test-config.mjs.`);
      process.exit(1);
    }
    text = text.replace(pattern, replacement);
  }
  writeFileSync(file, text);
  console.log(`changed ${file}`);
}

change("capacitor.config.ts", [
  ["webDir", /webDir:\s*'dist'/, "webDir: 'dist-e2e'"],
  ["server.url", /url:\s*'https?:\/\/[^']+'/, `url: '${TEST_URL}'`],
  ["server.cleartext", /cleartext:\s*false/, "cleartext: true"],
]);

change("android/app/src/main/AndroidManifest.xml", [
  [
    "the closing </application> tag",
    /(\s*)<\/application>/,
    `$1    <!-- Emulator tests only: nothing is reported to the real Firebase project. -->` +
      `$1    <meta-data android:name="firebase_analytics_collection_deactivated" android:value="true" />` +
      `$1    <meta-data android:name="firebase_crashlytics_collection_enabled" android:value="false" />` +
      `$1    <meta-data android:name="firebase_performance_collection_deactivated" android:value="true" />` +
      `$1</application>`,
  ],
]);
