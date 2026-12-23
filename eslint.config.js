import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "dist",
      // The built read-only test app.
      "dist-readonly",
      // The app built for the browser tests, and what those tests leave behind.
      "dist-e2e",
      "playwright-report",
      "playwright-report-android",
      "test-results",
      // The local test backend's own copy of the Tally server functions, made by
      // supabase/tests/e2e/start.sh (git-ignored). The originals in
      // supabase/functions/ are linted.
      "supabase/tests/e2e/stack/supabase/functions/**",
      // Build output inside a package, such as the Tally connector's.
      "**/dist/**",
      // Claude Code keeps worktrees here: whole copies of the repo.
      ".claude/**",
      // Salesforce Lightning components: their decorators need another parser.
      "lwc/**",
    ],
  },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": [
        "warn",
        { allowConstantExport: true },
      ],
      "@typescript-eslint/no-unused-vars": "off",
    },
  }
);
