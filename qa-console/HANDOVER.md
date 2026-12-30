# Bringing the QA set-up to the main QuickApp project

This copy of QuickApp is where the QA Console was built and proved. This page says what the main project needs before the console can check it, and the steps to get there. Nothing here has been done to the main project yet.

## What moves, and what does not

| Part | Moves as it is? | Where it is |
| --- | --- | --- |
| The console | Yes | `qa-console/` |
| The browser tests and their helpers | Yes, if the main project is the same app | `e2e/` |
| The practice database: scripts and invented records | Yes, but see "The invented records" | `supabase/tests/e2e/` |
| The project's own notes for the console | Yes, then correct them | `e2e/qa-project.json` |
| The database structure, without records | **No.** It must be the main project's own | `supabase/tests/qa/` |
| Commands in `package.json`, the build for tests in `vite.config.ts`, lines in `.gitignore` | **No.** They are added by hand | project folder |
| Plans and generated tests | No. They are written for the project they run on | `e2e/plans/`, `e2e/generated/` |
| The record of checks, decisions and pushes | No. It stays on the PC, outside any project | `QuickApp QA Console` in your own folder |

## The steps

1. **Look first.** In `qa-console/`, run `npm run handover -- "C:\path\to\the\main\project"`. It changes nothing. It lists what would be copied, what is there already and differs, and what is left to do by hand.
2. **Copy.** The same command with `--copy` at the end copies the files the main project does not have. It never overwrites, deletes, commits or pushes. The copied files show as new files in the main project.
3. **Do the hand work** the command listed (below: "By hand").
4. **Give the main project its own database structure** (below: "The database structure").
5. **Install** in the main project: `npm install`, then `npx playwright install chromium`.
6. **Open the console on the main project.** Settings, "Project folder": choose the main project. Set the main branch and, if needed, the development branch.
7. **Read "Whole app", "Is this project ready?"** in the console. Every line must say Yes before a check can run.
8. **Run one check** with the existing tests before any new test is written. It uses no Claude.
9. **Read the new files in the main project and commit them there**, on a branch of their own.

## By hand

**`package.json`, under `"scripts"`** (the command in step 1 prints the exact lines that are missing):

- `typecheck`, `lint`, `build`, `test`: the four free checks.
- `e2e:start`, `e2e:build`, `e2e`, `e2e:stop`: the practice database, the test copy of the app, the browser tests.

**`package.json`, packages:** `@playwright/test` and `supabase` (the command line tool), both as development packages.

**`vite.config.ts`:** the build for tests, mode `e2e`. Copy the block from this project. It swaps the live address and key in `src/integrations/supabase/client.ts` for the local ones and stops the build when the address is not on this PC or a built file still names the live backend. Check that the two lines it replaces in `client.ts` read the same in the main project; if not, the build says so and stops.

**`.gitignore`:** `supabase/tests/e2e/.auth/` (the generated test passwords), `dist-e2e/`, `supabase/tests/e2e/stack/supabase/functions/`, `test-results/`.

## The database structure

The practice database is built from the structure of the real database, without any record. That structure belongs to one project and cannot be copied from this one.

- **What is needed:** a structure-only dump of the main project's live database (tables, functions, triggers and access rules; no rows), saved in `supabase/tests/qa/`. It must not contain a record, a password or a key: read it before it is committed.
- **Who makes it:** a person with access to that database. The console and Claude do not connect to a live database.
- **Then:** `supabase/tests/e2e/start.sh` names the file it loads (here `live-structure-2026-12-18.sql`); change that name to the new file. `supabase/tests/qa/structure-files.sh` lists what is applied after it (here: this copy's later migrations); in the main project it lists that project's own, or nothing.
- **Stand-ins:** `prepare.sql` replaces scheduled jobs and web calls by stand-ins that reach nothing. If the main project uses a database extension this copy does not, it needs a stand-in there too; `start.sh` stops at the first statement that fails and names it.

## The invented records

`supabase/tests/e2e/seed.sql` and `seed-users.mjs` create the test users and a few invented retailers, beats, products and an outstanding balance. They fit this copy's tables.

- If a table or column differs in the main project, `start.sh` stops and names the line.
- The four test users are `rep`, `rep2`, `admin` and `sysadmin`. If the main project needs other roles, add them in `seed-users.mjs` and name them in `e2e/qa-project.json` (`testUsers`).
- New tests for an area can only save what the invented records allow. Each area needs its records added before its tests are written.

## The Tally connector

This copy has the Tally connector; the main project may not.

- `e2e/tally-connector.spec.ts` is copied only when the main project has the connector.
- `e2e/admin-access.spec.ts` tests who may open the Tally Connector page. Without that page in the main project, those tests fail; leave them out there.
- `start.sh` copies the connector's server functions into the practice database (the lines with `tally-`). Without the connector, remove those lines.

## The project's own notes: `e2e/qa-project.json`

The console reads this file from the project it checks. Every key is optional.

| Key | What it is | Without it |
| --- | --- | --- |
| `testUsers` | The names a test signs in with | `rep`, `rep2`, `admin`, `sysadmin` |
| `notTestable` | Pages a browser cannot test, or only up to a point, each with why | None listed |
| `areas` | Area names and the pages that belong to each (`*` at the end means "starts with") | An area is worked out from the page's address |
| `testsAtATime` | How many test files run side by side (1 to 8) | 1 |

Keep `testsAtATime` at 1 until it is proved otherwise. The tests share one practice database, and this copy's own settings say they run one after another for that reason. Running the existing tests with 2 a few times, and comparing the results with a run one by one, shows whether it is safe. That costs time, not Claude.

## What the main project decides for itself

- **The main branch** the final Approve pushes to, and who may push to it. The console pushes with the git sign-in of the PC it runs on.
- **What a push sets off.** In this copy, a push to the branch connected to Lovable deploys every server function. The console shows what is in a push; it does not know what the main project's hosting does with it.
- **Docker Desktop.** Free for small companies by Docker's terms; check them for your company.
- **Claude.** The console uses the Claude Code sign-in of the PC. Each plan, new test, fix try and repair try is one start; the Records screen shows what each used.

## Later: tests for the whole app

Left for later on purpose, because it uses a large share of a Claude plan. When it is time:

1. On "Whole app", tick the areas in the order you want them.
2. Add the invented records the first area needs.
3. Run a check and name that area under "New tests". Approve the plan's items; each new test runs three times.
4. Read on the Records screen what the area used, and decide the pace from that.
