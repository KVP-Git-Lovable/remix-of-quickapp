# QA pipeline

Every push and pull request is checked automatically. When a check fails, Claude first sorts the failure; for a real defect in the app's code it proposes a fix as a pull request, and everything else is reported without a change. Claude also reviews every pull request with comments. A person reviews and approves; nothing merges by itself.

## How it works

```
push / pull request
      │
      ├──► Claude review  (.github/workflows/claude-review.yml, pull requests only)
      │        comments on the changes; cannot approve, merge or edit
      ▼
QA  (.github/workflows/qa.yml)
  typecheck · lint · build · unit tests · server function tests
  Tally connector tests (Windows) · npm audit · secret scan
  on pull requests and nightly also: database tests · browser tests
      │
      ├── failed ──► QA auto-fix  (.github/workflows/qa-autofix.yml)
      │                1. Claude SORTS the failure: app defect, database defect, wrong test,
      │                   flaky test, migration, environment or network.
      │                2. An app defect: Claude fixes the cause, the checks run again, and the
      │                   fix is opened as a pull request from a new branch qa-autofix/….
      │                3. Anything else: a report on the pull request; no code is changed.
      │
      └── passed (push to Dev) ──► TestSprite  (.github/workflows/testsprite.yml)
                       deploy the read-only build (PLACEHOLDER until a host is chosen)
                       → confirm the address is a read-only session
                       → run the TestSprite tests against it

A person reviews every pull request and approves it; branch protection keeps failed checks from merging.
```

## Check levels

Fast checks run all the time. Slower and paid checks run less often.

| When | What runs | Where |
|---|---|---|
| Every push, any branch | Types, lint, build, unit tests, server function tests, Tally connector tests, `npm audit`, secret scan of the new commits | `qa.yml` |
| Every pull request | The same, plus the database tests (job *Database - structure, migrations, access rules*) and the browser tests (job *Browser - Playwright on a local backend*) | `qa.yml` |
| After a merge into `Dev` (QA passed) | TestSprite whole-app tests against the deployed build | `testsprite.yml` |
| Every night, 02:00 India time | All QA checks, a secret scan of the whole history, TestSprite against `TESTSPRITE_BASE_URL`, and a look at the published app (`PRODUCTION_URL`) | `nightly.yml` |
| Every night, by hand, and on a `qa/` branch when the Android app or its tests change | The Android app in an emulator | `android.yml` |
| Before a release | Every QA check on the commit to be released, then a person's approval | `release.yml` |
| After publishing | A look at the published app from outside: it answers and is the normal app | `smoke.yml` |

TestSprite and the auto-fix cost money per run (TestSprite credits and the usage of a Claude subscription). That is why they don't run on every push.

A push to a branch whose name starts with `qa/` also runs the database and browser tests, without a pull request: that is where work on the tests themselves is tried.

### 1. QA checks (`qa.yml`)

Runs on every push to any branch and on every pull request. It needs no secret and deploys nothing.

| Check | Command | Notes |
|---|---|---|
| Types | `npm run typecheck` | Checks both `tsconfig.app.json` and `tsconfig.node.json`. |
| Lint | `npm run lint` | Errors from before the gate are listed in `eslint-suppressions.json`, so only new ones fail. Shrink that file with `npm run lint:prune`, never regenerate it to hide an error. |
| Build | `npm run build` | |
| Unit tests | `npm test` | Vitest, `src/**`. |
| Server functions | `npm run test:functions` | Deno tests in `supabase/functions`. They assume a UTC clock. |
| Tally connector | `npm run test:connector` | Both `tally-agent` suites, on Windows. |
| Packages | `npm audit --audit-level=high` | |
| Secrets | gitleaks | Uses `.gitleaks.toml`. The repository and its Actions logs are public, so findings are redacted. |

### Database tests (`supabase/tests/qa/`)

These tests run on a **throwaway local PostgreSQL 18 database** with the structure of the live database. Nothing connects to Supabase, and the database is deleted afterwards. `supabase/tests/qa/run.sh` builds it from:

1. `00_harness.sql`: stand-ins for what Supabase provides.
   - the API roles;
   - `auth.uid()`, which reads the sign-in a test sets;
   - `pgcrypto`;
   - pg_cron, pg_net and vault stand-ins, which only record: a scheduled job never runs, and a web call is never sent.
2. `live-structure-2026-12-18.sql`: the structure of the live database, without records. It was made with `pg_dump --schema-only`; a company e-mail and another project's address are replaced by `example.invalid`.
3. the seven files in `supabase/staging-sync/`;
4. **every migration file from `20261218120000` on.** This is the migration check: a new migration that does not apply to the live structure fails the job.

Then every file in `supabase/tests/qa/tests/` runs in its own transaction, which is rolled back.

| Test | What it proves |
|---|---|
| `10_distributor_isolation.sql` | Signed in to the portal, distributor A sees its own records, and none of distributor B's: distributors, portal users, stock, primary orders, van stock, retailers, orders and beats. (All active vans are visible to every signed-in user; that is intended.) A retailer linked to A by A's exact name stays visible to A. |
| `20_pricing.sql` | Each distributor gets its own price book's price, and changing A's book leaves B's price alone. A book that starts tomorrow does not apply yet, and without a book the standard price applies. Both pricing modes are checked (normal, and price-book-only ordering). |
| `30_no_duplicates.sql` | An order sent three times through `sync_order_with_items` (as the app's offline sync sends it) is stored once. A payment sent twice (the app's upsert on its id) is stored once. Each changes the retailer's outstanding amount only once. |
| `40_van_stock_returns.sql` | The van stock settlement cases of `supabase/tests/dms_settle_van_day_returns.sql`. |
| `50_daily_beat_plan.sql` | A daily beat plan (the plan a manager assigns to a rep for a day) can be stored. |

The same job also runs the Tally database tests (`supabase/tests/tally/run_local.sh` and `run_details_local.sh`).

Run them on your own PC. PostgreSQL 18 must be installed; nothing is downloaded:

```
PG_BIN="/c/Program Files/PostgreSQL/18/bin" bash supabase/tests/qa/run.sh
```

- Run single files by naming them after the command, e.g. `tests/20_pricing.sql`.
- With `QA_KEEP=1` the database is left running so you can look around; the script prints how to stop it.

**Fixes for the live database (`supabase/live-fixes/`).** A fix that a test shows is needed is prepared as one file. Each file:

- is one transaction;
- stops without changing anything if the live database is not in the expected state;
- has a header that says what it changes and what to check first.

How a fix goes from file to live:

1. `QA_PENDING_FIXES=1 … run.sh` applies the waiting fixes to the test database, to prove them.
2. A person applies the file in the live project's SQL editor. No workflow or tool does that automatically.
3. After it is applied, move the file to `supabase/live-fixes/applied/`. `run.sh` applies everything in there on every build, so the test database stays like live.

**Keeping the structure copy current.** Changes reach the live database through files in this repository: new staging-sync files, or new migrations. The build applies those on top, so the copy only needs replacing if the live database was changed some other way. To replace it, an owner of the Supabase project exports the structure only (`pg_dump --schema-only`). Then:

1. Replace the same two values as before.
2. Rename the file with the new date.
3. Remove from `run.sh` the staging-sync and migration files the new copy already holds.

### Browser tests (`e2e/`, Playwright)

These tests click through the real app in a browser, and **their saves are real**, but only in a throwaway local Supabase that runs in Docker on the same machine. Nothing reaches the live backend:

- **The backend** (`supabase/tests/e2e/start.sh`, `npm run e2e:start`):
  - It starts a local Supabase with its own settings (`supabase/tests/e2e/stack/`, never linked to a hosted project) and resets it.
  - It loads the same live structure and files as the database tests.
  - Scheduled jobs and outgoing web calls are replaced by stand-ins that only record (`prepare.sql`).
  - It creates the test users (`seed-users.mjs`) and invented records (`seed.sql`).
  - Every script refuses an address that is not on this PC.
- **The test users.** Passwords are made up on every start and kept only in the git-ignored `supabase/tests/e2e/.auth/users.json`.
  - Two field sales reps, each with their own records. Their security profile "E2E Field Sales" holds every permission except the `admin_` ones and none to see everyone's records.
  - An administrator: the `admin_` permissions too, on a profile that is not a system profile.
  - A system administrator: the same on a system profile.
- **The Tally connector's server functions** run in the local backend as well (`tally-agent-pair`, `-poll`, `-ack`, `-heartbeat`, `-status`, `tally-enqueue`). `start.sh` copies only these from `supabase/functions/`: no function that calls an outside service runs there.
- **The app** (`npm run e2e:build`, folder `dist-e2e`):
  - It is the same app, built in mode `e2e`.
  - `vite.config.ts` swaps the live address and key in Lovable's generated `src/integrations/supabase/client.ts` for the local ones. They are passed in the environment, never written to a file.
  - The build fails unless the address is on this PC.
  - The build also fails if any finished file still names the live backend.
- **The tests** (`npm run e2e`):
  - Every request to any address outside this PC is blocked (`e2e/fixtures.ts`).
  - A test checks what it saved by reading the local database (`db()` in the fixtures).
  - Tests run one after another on one shared database, so run `npm run e2e:start` before each run to begin from the same records.

| Test file | What it proves |
|---|---|
| `e2e/auth.spec.ts` | A wrong password stays on the sign-in page with a message; the rep signs in; a signed-out visitor is sent away from a protected page; no request goes to the live backend. |
| `e2e/payment.spec.ts` | Collecting a full payment stores exactly one payment for the right retailer and rep, sets the outstanding amount to zero, and removes the retailer from the pending payments list. |
| `e2e/retailer.spec.ts` | Required fields are checked before anything is saved; a new retailer is saved with its owner, beat, distributor, phone, address and location, and appears in the rep's list. |
| `e2e/retailer-list.spec.ts` | My Retailers on a new device with a bad connection: a slow answer is waited for and the retailers appear; a failed load says "Could not load your retailers" with a *Try again* button that then works. It never says the rep has no retailers. |
| `e2e/beat.spec.ts` | A beat cannot be created without a name; a new beat is stored for the rep who made it and shows in their list. |
| `e2e/order.spec.ts` | A credit order is stored once with its line and total, and raises the retailer's outstanding amount. **An order made with the browser offline is stored exactly once after reconnecting**, even when the sync is triggered again. |
| `e2e/admin-access.spec.ts` | The Tally Connector page: a sales rep is sent back to the dashboard, an administrator who is not a system administrator is told so and sees no control, a system administrator gets the page. |
| `e2e/tally-connector.spec.ts` | The cloud side of the Tally connector, with the test playing the connector (no TallyPrime): this cloud answers as the classic one; nothing is given without a credential; a pairing code works once and the token is not kept; a new retailer becomes exactly one ledger job; an acknowledged job is not handed out again; another token cannot acknowledge it. |
| `e2e/own-records.spec.ts` | Each of the two reps sees only their own retailers, beats and outstanding payments, and the database refuses a rep the other's retailers when asked directly with their own session. |

Run them on your own PC. This needs Docker running and PostgreSQL's `psql`:

```
PG_BIN="/c/Program Files/PostgreSQL/18/bin" npm run e2e:start
npm run e2e:build
npm run e2e
npm run e2e:stop
```

After a failure, the report with screenshots, video and a step-by-step trace is in `playwright-report/`; open it with `npx playwright show-report`.

On GitHub, the result of every browser test and every database test is listed on the checks page of the pull request (the job's summary, written by `scripts/qa/e2e-summary.mjs` for the browser tests). A failed browser run also keeps its report as the artifact `playwright-report`.

**Attendance is given, not tested.** The app's own check-in ("Start My Day") needs a profile photo and a face check against the camera, which a test browser cannot pass. Order entry asks for today's attendance, so `seed.sql` gives the reps an attendance row for today.

The local Supabase runs PostgreSQL 17, the highest version its tool offers; live runs 18. The whole live structure loads into it without an error, and the database tests above run on 18.

### Android (`android.yml`, `e2e-android/`)

The Android app (`android/`, Capacitor) is a shell: it shows the published web app, loaded from its address, and adds the phone's parts (camera, location, network state, notifications, what is kept on the device). So most of the app is tested by the browser tests; the Android tests are about what the shell and the phone add.

How a run works, all on GitHub's runner:

1. The same local backend and browser-test build as for the browser tests.
2. `scripts/qa/android-test-config.mjs` changes the runner's own copy of two files:
   - `capacitor.config.ts`: the app loads the test build from the runner instead of the published app;
   - `AndroidManifest.xml`: Firebase reporting is off.

   The repository's files are not changed, and the script refuses to run on a developer's PC without `--here`.
3. `npx cap sync android` and `./gradlew assembleDebug` build the debug app. A broken Android build fails here.
4. An emulator starts (Android 14, without Google's services) and the app is installed. `adb reverse` makes the runner's test server and local Supabase reachable inside the emulator as `127.0.0.1`, so nothing leaves the runner.
5. The tests in `e2e-android/` drive the app through its web view (Playwright's Android support), and check the database like the browser tests do.

| Test (`e2e-android/app.spec.ts`) | What it proves |
|---|---|
| It opens the app from the test server | The shell starts and shows the app; the test build, not the published one. |
| A sign-in survives closing the app | What the app keeps on the device is still there after it was closed completely and opened again. |
| An order made without a network is stored exactly once | With the phone in airplane mode and the backend out of reach, the order is kept on the device; after the network is back it is in the database once. |
| The order is still there after the app was closed | Restart and recovery after the sync. |

Not covered yet: the permission questions the phone asks (location, camera, notifications), the camera itself, push notifications, syncing while the app is in the background, and a real phone. An emulator run takes about half an hour, which is why it is not part of every pull request.

### 2. Automatic fixes (`qa-autofix.yml`)

This runs when a QA, Nightly or TestSprite run fails, for runs that started in this repository. It never runs for forks.

**Not every failed test is a bug in the app.** So before any code is touched, Claude sorts the failure into one kind:

| Sorted as | Meaning | What happens |
|---|---|---|
| App defect | The app's or a tool's code in this repository is wrong. | Claude fixes it; the fix is offered as a pull request. |
| Database defect | The live database's structure or rules are wrong (a database test fails on the live structure copy). | Report only. It needs a fix file in `supabase/live-fixes/` that a person applies. |
| Wrong test | The test expects the wrong thing, or its own code is broken. | Report only. A person corrects the test; Claude never weakens one. |
| Flaky test | The same code passes and fails (a timeout, a race). | Report only. |
| Migration | A migration file of the change does not apply to the live structure copy. | Report only. |
| Environment | The runner, a tool, a version, a missing setting or secret. | Report only. |
| Network | A download or an outside service was unreachable. | Report only. |

Claude also says how sure it is. A fix starts only for an app defect it is at least 60% sure of; an unsure, missing or unreadable answer is reported as "not sorted" and nothing is changed.

A report is a comment on the pull request the failed run belongs to, and only on a pull request of this repository. It says what failed, what shows it, and the next step. For a push without a pull request, the nightly run and TestSprite, it is in the workflow run's summary only. A fix that was made but refused (a protected path, a renamed file, a deleted test) is reported the same way.

The three jobs:

1. **Fix job**, with a read-only GitHub token:
   - It checks out the commit that failed.
   - It collects the end of each failed job's log and the change that was checked.
   - It collects the test reports the failed run kept: for a failed browser test, the error with the page's state and a screenshot; and TestSprite's results.
   - Claude (`anthropics/claude-code-action`, model `claude-opus-5-5`) sorts the failure with read-only tools.
   - For an app defect only: Claude fixes the cause (at most 40 turns). It has a fixed list of tools: it can read and edit files and run the checks, but it cannot commit, push, or run other commands.
   - The checks run again after Claude, whatever Claude reported.
   - The result leaves the job only as files: the sorting, and a patch if there is one.
2. **Propose job**, with no Claude token, running no code from the repository:
   - It runs only for an app defect with a patch.
   - It refuses a patch that touches a protected path, renames a file or deletes a test.
   - It pushes the patch to a **new** branch `qa-autofix/<run id>-<attempt>` and opens a pull request into the branch that failed.
   - The pull request is a draft when the checks still fail after the fix.
   - Its description says how the failure was sorted, what was changed and why. It flags changed tests (check that none was weakened) and changed server functions.
3. **Report job**, with no Claude token: writes the comment when nothing was fixed.

Limits:

- **No push to existing branches:** it never pushes to `Dev`, `main` or any other branch that already exists, and it never merges.
- **One attempt per failure:** a failure on a `qa-autofix/` branch is not looked at again. A branch with an open pull request fails twice in QA (once for the push, once for the pull request); only the pull request's run is sorted.
- **Protected paths, never changed:**
  - `.github/`
  - `supabase/migrations/` and `supabase/staging-sync/`
  - `android/gradle/wrapper/gradle-wrapper.properties`
  - `eslint-suppressions.json` and `.gitleaks.toml`
  - the check settings: `scripts/qa/`, `eslint.config.*`, `vitest.config.*`, `playwright.config.*`, every `tsconfig*.json`
  - `.env*` files in any folder
  - `testsprite_tests/tmp/`
- **Tests are never deleted:** a patch that deletes a file under `e2e/`, `supabase/tests/`, `tests/`, `testsprite_tests/`, a `test/` folder, or any `*.test.*` or `*.spec.*` file is refused. A changed test is flagged in the pull request.
- **Renames and moves are refused,** because they could hide a deleted test or a moved protected file. A change to `package.json` or `package-lock.json` is flagged in the pull request, so its check scripts can be looked at.
- **If Claude stops early** (for example at its turn limit), what it changed is still checked and offered. The pull request then says so.
- **Secret scan failures are not given to Claude.** A leaked secret must be removed and replaced by a person.
- **QA does not run on the fix branch by itself.** GitHub does not start workflows for a push or pull request made with the workflow's own token. The fix job already re-ran typecheck, lint, build and unit tests. To run the full QA on the pull request, close and reopen it, or push a commit to it.
- **Pull requests: the commit, not the merge.** QA tests a pull request merged with its target branch, but the fix job works on the pull request's own commit. A failure that only appears after that merge may not show up, and then Claude finds nothing to fix.
- **A re-run gets its own branch:** if a re-run of QA fails again, its fix goes to `qa-autofix/<run id>-<attempt>`.
- **Who can trigger it:** anyone who can push to this repository can make this workflow run their code with the Claude token, which is one person's Claude subscription. Give write access only to people you trust.

### Claude's review of pull requests (`claude-review.yml`)

Claude reviews every pull request made in this repository (not drafts, not forks, not the automatic `qa-autofix/` branches) and writes what it finds as comments: on the line for a specific finding, and one summary comment at the end. It looks for, in this order:

1. defects;
2. security and data: who can see what, keys, customer data;
3. broken rules of `AGENTS.md`;
4. risks to the database and TallyPrime;
5. missing or weakened tests.

**It cannot approve, request changes, merge, push or edit.** Its tools are reading the pull request and commenting, nothing else, and the job's token may only read code and write comments. It reads the files and never runs them. A new push to the pull request replaces a review that is still running.

Its comments are advice. The developer and the human reviewer decide; the required checks and the human approval are what allow a merge.

### 3. Whole-app tests (`testsprite.yml`)

These are the tests in `testsprite_tests/`: 26 tests covering sign-in, adding a retailer, orders, payments, beats and the Tally Connector page. The latest results, and what they do not cover, are in `testsprite_tests/testsprite-mcp-test-report.md`.

**Where they run.** TestSprite's browsers run in TestSprite's cloud. They sign in with the test account kept in TestSprite's saved environment, never in this repository, and click through the app at `base_url`.

**`base_url` must be the read-only test build** (`npm run build:readonly`). That build holds back every save, upload and server call in the browser (`src/lib/readOnlySession/`). A normal build would save real data, and new retailers, orders and payments go on to TallyPrime. So before TestSprite starts, the job runs `node scripts/qa/check-readonly.mjs <base_url>` and stops unless it confirms a read-only session.

**Deploy step: placeholder.** No host has been chosen yet. The `deploy` job in `testsprite.yml` holds a clearly marked placeholder, and until it is replaced a push only leaves a notice. To test a read-only build that is already deployed, run the workflow by hand: *Actions → TestSprite → Run workflow*, and give its address as `base_url`. When a host is chosen, the placeholder becomes these steps:

1. Build with `npm run build:readonly`.
2. Upload `dist-readonly/`.
3. Write the address to the `base_url` output.

The host must serve only `dist-readonly/`, never a dev server: a dev server hands out every file of the project. Do not point the tests at `sandbox.quickapp.ai`. People use that staging site every day, and it saves for real.

**TestSprite's command-line tool, not an Action.** The job runs `testsprite ci run` from the npm package `@testsprite/testsprite-cli`, pinned in `TESTSPRITE_CLI_VERSION`. This is TestSprite's documented way to run its tests in CI; a `TestSprite/run-action` GitHub Action does not exist. The command runs the test cases saved in the TestSprite project and waits for the verdict: a failed or blocked test fails the job. The pinned version (1.0.0) is newer than the documentation that was read (0.17/0.18). On the first real run, check that its options (`--project`, `--env`, `--target-url`, `--fail-on-skipped`, `--summary-file`, `--report`) are still accepted, with `testsprite ci run --help`. Results are kept as the artifact `testsprite-results`.

## Switching it on

Everything is built. These steps, in this order, put it to work. Until step 4, only the checks that run on a push or a pull request do anything.

1. **Apply the waiting fix to the live database** (`supabase/live-fixes/`):
   1. Run the read-only count query in the file's header.
   2. Run the file in the live project's SQL editor.
   3. Move the file to `supabase/live-fixes/applied/`.

   Do this before the fix file and the test that goes with it are pushed: the repository is public.
2. **Add the secrets and variables** listed below. Without `CLAUDE_CODE_OAUTH_TOKEN`, Claude's review and the auto-fix fail; the other checks do not need it.
3. **Open a pull request** from the QA branch. Its checks page then shows every check and each test's result. Claude's review comments on it once the token is set.
4. **Merge into the default branch (`Dev`).** From then on the auto-fix, the nightly run and the TestSprite run exist for GitHub: it only starts those from the default branch.
5. **Switch on branch protection and the required checks** ("Required checks and branch protection" below). Also allow GitHub Actions to create pull requests, and create the environment `production` ("Releasing").
6. **Later, when chosen:** a host and a separate test backend, so that TestSprite can test a deployed build (`testsprite.yml` holds the marked placeholder).

Known to be red today, and why:

- **`npm audit`:** 18 high or critical findings are left (23 December 2026) after every update inside the allowed version ranges was taken. Each of the 18 needs a major version of a core package (Vite, Firebase, React Router, PDF.js, the Capacitor tools, `@huggingface/transformers`, `@lovable.dev/mcp-js`) or has no fix on npm (`xlsx`). The check stays red on purpose until those upgrades are done; it blocks the release workflow, so do not make it a required check before that.
- **Database tests:**
  - `50_daily_beat_plan.sql`: the database refuses every daily beat plan and daily retailer assignment. The fix is ready in `supabase/live-fixes/2026-12-23_audit_trigger_per_table.sql` and not yet applied to live; with `QA_PENDING_FIXES=1` the test passes.
  - `40_van_stock_returns.sql`, cases 3 and 4: the test and the database disagree, and nothing is lost either way. The live settlement function empties the van when a day is closed (what was counted goes back to the warehouse); the test, last changed in October, expects that stock to stay on the van. Open decision: which of the two is right. Until then the test stays as it is and red.

## Secrets and settings to create

All of these are in the GitHub repository, under *Settings → Secrets and variables → Actions*, unless noted. Never write their values into a file.

| Name | Kind | Used by | What it is |
|---|---|---|---|
| `CLAUDE_CODE_OAUTH_TOKEN` | Secret | `qa-autofix.yml`, `claude-review.yml` | A token of a Claude subscription, not an API key. The person whose subscription is to be used runs `claude setup-token` in a terminal of their own, approves in the browser and saves the printed token as this secret. Each sorted failure, each fix attempt and each review then uses that person's subscription; nothing is billed per use. To move it to another person, they make a new token and replace the secret. To pay per use instead, give the action `anthropic_api_key` with a key from the Claude Console in both workflow files: one of the two, never both. |
| `TESTSPRITE_API_KEY` | Secret | `testsprite.yml` | An API key from the TestSprite web portal. It is tied to the member who made it. |
| `TESTSPRITE_PROJECT_ID` | Variable | `testsprite.yml` | The id of the TestSprite project that holds the 26 test cases. In the portal, check that the cases made from this repository are in it. |
| `TESTSPRITE_ENV` | Variable (optional) | `testsprite.yml` | The name of the TestSprite saved environment. Default: `staging`. |
| `PRODUCTION_URL` | Variable (optional) | `smoke.yml`, `nightly.yml` | Address of the published app for the check after publishing. Empty: the check is skipped with a notice. |
| `TESTSPRITE_BASE_URL` | Variable (optional) | `nightly.yml` | Address of the deployed read-only build for the nightly TestSprite run. Empty: that run is skipped with a notice. |

Also set up these, outside the secrets list:

- **TestSprite saved environment:** create it in the TestSprite portal or with `testsprite project env create`. It holds:
  - the address of the read-only build;
  - sign-in mode `account`, with the **test account's** e-mail and password. That account is made for tests only and has no administrator rights.
- **Pull requests from workflows:** turn on *Settings → Actions → General → Workflow permissions → Allow GitHub Actions to create and approve pull requests*. Without it, the auto-fix cannot open its pull request.
- **Branch protection** (recommended) for `Dev` and `main`: require a pull request and the QA checks before merging.
- **Default branch:** GitHub runs `workflow_run` workflows only from the copy on the default branch (`Dev`). The auto-fix and the TestSprite run after QA start working once these files are merged there. The TestSprite run after QA is limited to pushes to `Dev`: once the deploy step is real, every run deploys and spends TestSprite credits.

These are only needed to run the exported test files yourself (below), not in CI:

| Name | What it is |
|---|---|
| `QA_BASE_URL` | Address of the read-only build. Default `http://localhost:8080`. |
| `QA_TEST_EMAIL`, `QA_TEST_PASSWORD` | The test account's sign-in. |

## Required checks and branch protection

Only a person with administrator rights on the GitHub repository can switch these on. Steps for `Dev`, then the same for `main`:

1. *Settings → Rules → Rulesets → New ruleset → New branch ruleset*. Name it after the branch, set *Enforcement status* to **Active**, and add the branch under *Target branches*.
2. Tick **Restrict deletions** and **Block force pushes**.
3. Tick **Require a pull request before merging**, with **1** required approval. Also tick *Dismiss stale pull request approvals when new commits are pushed* and *Require conversation resolution before merging*.
4. Tick **Require status checks to pass**, and *Require branches to be up to date before merging*. Add these checks, which are the job names in `qa.yml`:
   - `App - typecheck, lint, build, unit tests`
   - `Server functions - Deno tests`
   - `Tally connector - tests (Windows)`
   - `Secret scan`
   - `Packages - npm audit`: add this one only once `npm audit --audit-level=high` passes. Today it fails on known weaknesses in installed packages, and as a required check it would block every merge.
   - `Database - structure, migrations, access rules`: add it once it passes. Until then, findings are listed in the last QA report.
   - `Browser - Playwright on a local backend`
5. Leave *Bypass list* empty, so that nobody, administrators included, can merge past a failed check.
6. Save the ruleset.

A check appears in the list in step 4 only after it has run once on GitHub. If it is missing, push a branch first, then come back.

The release approval is a GitHub environment, *production*, with required reviewers: see "Releasing" below.

## Releasing

The app is published from Lovable, by a person. GitHub does not publish anything; it makes sure a release was checked and approved, and that what was published is the right thing.

**Set up once** (repository administrators):

1. *Settings → Environments → New environment*, name it `production`.
2. Tick **Required reviewers** and add the people who may approve a release. Without reviewers the approval step passes by itself.
3. Tick *Prevent self-review* if the person who starts a release must not approve it.
4. *Settings → Secrets and variables → Actions → Variables*: add `PRODUCTION_URL`, the address of the published app.

**Each release:**

1. Merge what is to be released into the release branch through reviewed pull requests.
2. *Actions → Release → Run workflow*: choose that branch, and say in one line what the release contains.
3. **Validation** runs every QA check on that commit, including the database and browser tests. A failed check stops the release. That includes the package audit: it fails today on known weaknesses, so it has to be dealt with before the first release through this workflow.
4. **Approval:** the run waits. A required reviewer opens it and presses *Review deployments → Approve*. The run then records who approved which commit.
5. Publish that commit from Lovable.
6. *Actions → Published app check → Run workflow*. It fetches only the app's own files, with no sign-in and nothing sent to the backend. It passes when:
   - the app answers;
   - it is the normal app, not the read-only or browser-test build;
   - its program is there;
   - a page opened by its address works.

   The same check runs every night. Run it on your own PC with `npm run smoke -- <address>`.

A push to the branch connected to Lovable also deploys the server functions in `supabase/functions/` to the live project (see `AGENTS.md`): compare them with the live database before that push, as before.

## How to add tests for a new feature

1. **Unit tests first.** Put a `*.test.ts` or `*.test.tsx` next to the code in `src/` and run `npm test`, or `npx vitest run <file>`. Pages that ask the database are tested with a mocked Supabase client, as in `src/pages/admin/TallyConnector.access.test.tsx`.
2. **Server functions.** Add a Deno test next to the function in `supabase/functions/` and run `npm run test:functions`.
3. **Tally connector.** Add tests in `tally-agent/test/` or `tally-agent/desktop/test/` and run `npm run test:connector`.
4. **Whole-app tests with TestSprite:**
   1. Describe the feature in `testsprite_tests/quickapp-test-brief.md`: where it is, what a person does, and what they should see in a read-only session, where saves are held back.
   2. Start the read-only build with `npm run preview:readonly`, then run `npm run check:readonly`, which must say OK. Point TestSprite (its MCP server in Claude Code, or the portal) at `http://localhost:8080`, never a dev server or a normal start.
   3. Let it add the test to the plan (`testsprite_tests/testsprite_frontend_test_plan.json`) and run it. Run three tests at a time: with more, the app's lists did not finish loading.
   4. Check the result:
      - If the app is wrong, fix the app.
      - If the test expects the wrong thing, correct the brief and the plan, then run the test again.
      - Never weaken a test so that it passes.
   5. Run `npm run scrub:tests`. TestSprite writes the test sign-in into every file it makes; the script replaces it with `QA_TEST_EMAIL` and `QA_TEST_PASSWORD`, replaces the address with `QA_BASE_URL`, and adds the read-only check. Then run `npm run scrub:tests -- --check`, which must say OK.
   6. **Read the new file before committing it.** The repository is public, and the script does not know customer names. Tests pick records by their place in a list, never by a name.
   7. Update `testsprite_tests/testsprite-mcp-test-report.md`.
5. **Running an exported test file yourself:** set `QA_BASE_URL`, `QA_TEST_EMAIL` and `QA_TEST_PASSWORD`, install Python Playwright, and run `python testsprite_tests/TC001_….py`. Every file first checks the read-only marks and stops if they are missing.

### Adding a browser test

Add a file `e2e/<name>.spec.ts`, following the existing ones:

1. Import `test`, `expect`, `signIn`, `user` and `db` from `./fixtures`, never from `@playwright/test` directly. That is what blocks requests to outside this PC.
2. Sign in with `signIn(page, "rep")`.
3. Do the steps through the page, as a person would.
4. Check the result in the database with `db("<table>?<filter>&select=<columns>")`, not only on the screen.
5. If the test needs a record to exist first, add it to `supabase/tests/e2e/seed.sql` (invented names only).
6. If it needs another kind of user, add one to `seed-users.mjs`.

### Adding a database test

Add a file `supabase/tests/qa/tests/NN_name.sql`, following the existing ones:

1. Open with `BEGIN;` and close with `ROLLBACK;`.
2. Create your own invented records inside it, never real ones.
3. To sign in as a user, set the sign-in claims and switch role:

   ```
   PERFORM set_config('request.jwt.claims', json_build_object('sub', <user id>, 'role', 'authenticated')::text, true);
   SET LOCAL ROLE authenticated;
   ```

   This makes reads go through the access rules (RLS), as the app's requests do. Use `RESET ROLE` to go back.
4. Report each passed check with `RAISE NOTICE 'ok: …'`. Collect the failures, and end with one `RAISE EXCEPTION` that lists them all.

Every new rule about who may see or change what needs such a test.

## What the tests cannot show yet

- **TestSprite's tests** run against the read-only session, which saves nothing. They can show that a save is held back, but not what happens after it. Some of their flows also need records the test account does not have (the TestSprite report lists these). For TestSprite to test saves, it needs a deployed test backend: its own Supabase project, with no Tally connector paired to it.
- **The browser tests** do save, into the local backend. Not covered yet:
  - the attendance check-in itself (it needs a face check);
  - managers and the distributor portal's own sign-in (the database test covers what a portal user can read);
  - visits, schemes and returns;
  - paid orders with a payment proof;
  - server functions other than the Tally connector's: the rest call outside services (WhatsApp, AI, Zoho) and do not run in the local backend.
