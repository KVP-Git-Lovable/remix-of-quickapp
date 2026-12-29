# QuickApp–Tally integration: what was built and what changed

This document describes the work done in this repository to connect QuickApp (cloud) with TallyPrime (on a Windows PC): the architecture, everything that is new, every existing file that was changed, what is running today, and how it was checked.

It is written for a developer taking over the code and for a person who uses or administers the connector. Setup and daily use are in `quickapp-tally-connection-guide.md`; this document does not repeat them.

State described: 15 December 2026, connector version 0.4.0. It contains no credentials and no customer data.

## 1. Summary

- **A Windows application was created.** The QuickApp Tally Connector is installed on the PC that runs TallyPrime. It collects jobs from QuickApp over outgoing HTTPS, reads from and writes to TallyPrime on `localhost`, and reports each result back.
- **A hardened backend was written but is not deployed.** Two database migrations, one new Edge Function and rewritten versions of four others exist only in this repository.
- **The QuickApp cloud was not changed.** The connector works with the backend that was already deployed. The hosted database was only read.
- **The connector is in use on one PC.** It is paired, and TallyPrime there holds the retailers, units, plain orders and receipts that QuickApp had queued.
- **The work is on branch `tally_connector`.** It is not merged into `Dev`.

## 2. Architecture

### 2.1 The running system

```text
 Browser (QuickApp users, Admin > Tally Connector)
        |
        | HTTPS
        v
 QuickApp Cloud (Supabase)
   Database:        tally_agents, tally_sync_queue,
                    tally_masters_cache, tally_entity_mappings
   Edge Functions:  tally-enqueue      browser adds a job
                    tally-agent-pair   pairing code -> device credential
                    tally-agent-poll   heartbeat + claim jobs
                    tally-agent-ack    result of one job
                    tally-agent-heartbeat   (in this repository, NOT deployed)
        ^
        | outgoing HTTPS only, with the device credential
        |
 Windows PC
   QuickApp Tally Connector (.exe)  <--- XML over HTTP, localhost:9000 --->  TallyPrime
```

- **Nothing calls into the PC.** The connector starts every conversation, so no port is opened and no firewall rule is needed.
- **The queue is the only meeting point.** QuickApp writes a job row; the connector claims it, does it in TallyPrime, and acknowledges it with TallyPrime's own answer.
- **One connector, one Tally company.** After pairing, the connector binds itself to the company open in TallyPrime (by its GUID) and refuses to work with any other.

### 2.2 Inside the connector

```text
 Window (sandboxed)   dashboard, sync activity, logs, settings
        |  validated IPC channels only; never receives the credential
 Main process         controller, tray, autostart, credential store (Windows DPAPI)
        |
 AgentService         start / stop / pair / settings / status
        |
 TallyAgent           one cycle: company check -> poll -> process -> acknowledge
        |                                   then a few earlier records, if any
   +----+-------------------+----------------------+
   |                        |                      |
 BackendClient         Job handlers           Tally client
 (apiClient.ts)        (jobs/classic.ts,      (tally/*.ts)
 two cloud contracts    jobs/pullMasters.ts)   export + import XML
```

- **One sync loop.** The command line and the desktop application both drive the same `TallyAgent`; the desktop application reaches it through `AgentService`.
- **Two cloud contracts.** `BackendClient` first tries the hardened contract. A heartbeat answered with HTTP 404 means the deployed ("classic") cloud, and the connector switches to it.
- **All TallyPrime XML in one place.** Every request shape, and whether it has been seen working on a real TallyPrime, is recorded in the header of `tally-agent/src/tally/schema.ts`.

### 2.3 One job, from QuickApp to TallyPrime

1. QuickApp writes a row to `tally_sync_queue`, for example `APP_TO_TALLY` / `LEDGER` with the retailer's details.
2. The connector asks TallyPrime which company is open. If it is not the bound company, the connector stops here.
3. The connector calls `tally-agent-poll` and receives the claimed job.
4. It checks the job against the sync scope, builds the import XML and sends it to TallyPrime.
5. It reads TallyPrime's counters. The job counts as stored only when they say so; HTTP 200 alone is not success.
6. It calls `tally-agent-ack` with `synced` or `failed` and TallyPrime's answer.

Jobs in the other direction (`RUN_SYNC`, `PULL_MASTERS`, `PULL_OUTSTANDING`) follow the same steps, except that the connector reads ledgers, balances and units from TallyPrime and attaches them to the acknowledgement.

## 3. What is new

### 3.1 The connector's agent core: `tally-agent/`

Node.js and TypeScript with no dependencies; Node runs the `.ts` sources directly.

| File | Role |
|---|---|
| `src/agent.ts` | `TallyAgent`: the cycle of company check, poll, process, acknowledge, and the sending of earlier records. |
| `src/service.ts` | `AgentService`: start, stop, pair, settings and status for a host application. |
| `src/apiClient.ts` | `BackendClient`: pair, heartbeat, poll and acknowledge for both cloud contracts, with response validation. |
| `src/jobs/classic.ts` | The deployed cloud's jobs: `LEDGER`, `STOCK_ITEM`, `SALES_VOUCHER`, `RECEIPT_VOUCHER` and the pull jobs. Holds the sync scope. |
| `src/jobs/pullMasters.ts` | The `PULL_MASTERS` job of the hardened contract, delivered in batches of 500. |
| `src/backlog.ts` | Reads `earlier-records.json` and keeps per-record progress. |
| `src/tally/schema.ts` | Every assumption about TallyPrime's XML, with its verification status. |
| `src/tally/import.ts` | Import XML for ledgers, units, stock items and vouchers; reading of TallyPrime's answer; Educational-mode dates. |
| `src/tally/masters.ts`, `company.ts`, `client.ts`, `xml.ts` | Reading masters and balances, identifying the open company, the HTTP client, and the XML reader. |
| `src/config.ts`, `state.ts`, `tokenStore.ts` | Settings, non-secret pairing state, and encrypted credential storage. |
| `src/logger.ts`, `logSinks.ts`, `activity.ts` | Logging with credential redaction, log files, and the job history. |
| `src/cli.ts`, `src/probe.ts` | Command-line host (`pair`, `run`, `status`, `unpair`, `probe`). |
| `test/` | 111 tests. A simulated cloud and a simulated TallyPrime stand in for the real ones. |

### 3.2 The desktop application: `tally-agent/desktop/`

Electron, with its own `package.json` and lockfile.

| Part | Role |
|---|---|
| `src/main/` | Main process: controller, IPC handlers, window security rules, tray, autostart, preferences, the built-in QuickApp Cloud address. |
| `src/preload/preload.cts` | The only bridge between the window and the main process. |
| `src/renderer/` | The window: plain HTML, CSS and TypeScript, no framework. |
| `src/shared/` | The IPC contract, payload validation and status wording. |
| `scripts/` | Build, icons, a mock backend, and two walk-throughs (`smoke`, `smoke:classic`). |
| `test/` | 53 tests with a fake window, tray and IPC. |
| `electron-builder.yml`, `build/` | The NSIS installer definition. |
| `release/QuickApp-Tally-Connector-Setup.exe` | The built installer, version 0.4.0. It is not code-signed. |

### 3.3 Backend additions (written and tested locally, not deployed)

| File | Content |
|---|---|
| `supabase/migrations/20261210130000_tally_security_hardening.sql` | Pairing codes and device tokens stored only as hashes, expiring single-use codes, a rate limit on pairing, a read-only queue for the browser, and administrator-only functions. |
| `supabase/migrations/20261210140000_tally_mvp_backend.sql` | Binding of an agent to a Tally company by GUID, a heartbeat, job claims per agent, retries with backoff, delivery in batches, and one active agent per company. |
| `supabase/functions/tally-agent-heartbeat/` | New Edge Function: reports status without claiming jobs. |
| `supabase/functions/_shared/tally/security.ts`, `security.test.ts` | Validation and hashing helpers for the Edge Functions, with 14 tests. |
| `supabase/tests/tally/` | Database tests (14 scenarios) and a script that runs them on a throwaway local PostgreSQL. |
| `src/pages/admin/TallyConnector.new-backend.tsx` | The admin page written for the hardened backend. It is not routed. |

Both migrations are additive: no table or column is dropped.

### 3.4 Documents: `docs/tally/`

| File | Content |
|---|---|
| `quickapp-tally-connection-guide.md`, `.pdf` | Architecture, setup, what is synchronised, daily use and troubleshooting. |
| `quickapp-tally-changes.md`, `.pdf` | This document. |
| `staging-deployment.md` | The order in which to deploy the hardened backend. Not executed. |
| `e2e-test-checklist.md` | A first end-to-end test of the hardened backend. Not run. |

`tally-agent/README.md` and `tally-agent/desktop/README.md` describe the two packages. The first was written for version 0.1.0 and does not yet cover the deployed cloud's jobs.

## 4. Existing files that were changed

| File | What changed |
|---|---|
| `AGENTS.md` | Architecture notes for the Tally integration were added: security rules, pairing, company binding, the two contracts, earlier records, the sync scope, Educational mode. |
| `supabase/functions/tally-agent-pair/index.ts` | Rewritten for the hardened contract: the device token is created at redemption and all failures give one generic answer. |
| `supabase/functions/tally-agent-poll/index.ts` | Rewritten: requires the bound company's GUID and records each claim against the agent. |
| `supabase/functions/tally-agent-ack/index.ts` | Rewritten: accepts batches for a job in progress and a final acknowledgement, only from the agent that claimed the job. |
| `supabase/functions/tally-enqueue/index.ts` | Rewritten: system administrators only, and only the manual pull commands. |
| `supabase/functions/_shared/tally/context.ts` | Shared authentication for users and agents, and error answers that never carry database text. |
| `supabase/config.toml` | Lists the five Tally functions, including the new heartbeat, with `verify_jwt = false`; each function authenticates in its own code. |
| `src/integrations/supabase/types.ts` | Edited by hand for the hardened backend's new columns and functions. Regenerate it after a deployment. |

`src/pages/admin/TallyConnector.tsx`, the page for the deployed cloud, is unchanged. No other QuickApp screen, table or function was touched.

## 5. Deployed and not deployed

| Piece | State |
|---|---|
| QuickApp cloud (database and Edge Functions) | Unchanged. It runs the backend that was deployed before this work. |
| The two new migrations | Not applied. |
| The Edge Function sources in this repository | Not deployed. They differ from the deployed functions. |
| Admin page at `/admin/connectors` | The page in the repository matches the deployed cloud. |
| Connector 0.4.0 | Installed and paired on one PC. |
| Source control | On branch `tally_connector`; not merged into `Dev`. |

**Do not deploy the pieces separately.** The Edge Functions in this repository call database functions that exist only after the two migrations, and the hardened backend needs `TallyConnector.new-backend.tsx` in place of the current admin page. Deploying one without the others breaks the working setup. `staging-deployment.md` gives the order. The connector is built to need no change for the switch: it detects the hardened backend by its heartbeat function. That path has run only against the simulated cloud.

## 6. Connector versions

| Version | What it added |
|---|---|
| 0.1.0 | Agent core and desktop application for the hardened backend: pairing, heartbeat, `PULL_MASTERS`, installer. |
| 0.2.0 | Support for the deployed cloud: detection by the missing heartbeat function, the four `APP_TO_TALLY` job types, balances, and company binding kept on the PC. |
| 0.3.0 | Earlier records: sends records that QuickApp queued before the PC was paired, from an export file, without telling QuickApp. |
| 0.4.0 | The sync scope (section 7), creation of a missing unit and sales ledger, and date handling for TallyPrime in Educational mode. |

## 7. What the connector synchronises (version 0.4.0)

| Data | QuickApp → Tally | Tally → QuickApp |
|---|---|---|
| Retailers | Ledger under `Sundry Debtors`. | Ledger and closing balance on each sync; QuickApp sets the pending amount of a mapped retailer. |
| Units | A product's unit is created when missing. The stock item is not sent. | Units are read on each sync. |
| Orders without item lines and without a discount | Sales voucher; a missing sales ledger is created. | Not possible with the deployed cloud. |
| Payment collections | Receipt voucher, for a retailer whose ledger is in TallyPrime. | Not built. |

- **Outside the scope:** stock items, godowns, orders with item lines, orders with a discount, ledgers outside `Sundry Debtors`. Such a job is acknowledged as failed with a reason starting "Outside this connector's sync scope", and nothing is sent to TallyPrime.
- **Widening the scope:** `"syncScope": "full"` in the connector's `config.json` switches every job type back on.
- **Educational mode:** a voucher is sent on its own date first. Only when TallyPrime refuses the date is it sent on the nearest of the 2nd and the last day of its month, with its own date in the narration.

## 8. How it was checked

| Check | Result on 11 December 2026 |
|---|---|
| Agent tests (`node --test "test/**/*.test.ts"` in `tally-agent/`) | 111 of 111 pass |
| Desktop tests (`npm test` in `tally-agent/desktop/`) | 53 of 53 pass |
| Walk-through of the real application against a simulated cloud and TallyPrime (`npm run smoke:classic`) | 18 of 18 checks pass |
| Edge Function helper tests (`node --test supabase/functions/_shared/tally/security.test.ts`) | 14 of 14 pass |
| Database tests on a throwaway local PostgreSQL (`supabase/tests/tally/run_local.sh`) | 14 of 14 scenarios pass |

On the real TallyPrime (one PC, Educational mode), after pairing:

- 135 retailer ledgers, the units `kg` and `Grams`, the `Sales` ledger, 29 orders and 21 receipts were stored. 45 of the 50 vouchers went on a moved date.
- 16 orders were skipped by the scope: 14 have item lines and 2 have a discount.
- The balances read back from TallyPrime match those 50 vouchers exactly: the `Sales` total, the `Cash` total, and the 26 retailer balances that are not zero.

Not verified:

- A licensed TallyPrime, stock items and orders with item lines have never run against a real TallyPrime.
- The hardened Edge Functions have never been executed; only their database functions and helpers were tested.
- TallyPrime's Day Book was not inspected; the evidence is TallyPrime's answers and its balances.

## 9. Known limits and open items

- **Orders and receipts do not flow from TallyPrime to QuickApp.** The deployed cloud has no intake for sales vouchers, and the connector does not read vouchers.
- **A ledger created in TallyPrime does not become a retailer.** The cloud only keeps it in its copy of Tally's masters.
- **One connector per agent.** Pairing a second connector with the same agent cancels the first one's credential.
- **Pending amounts follow TallyPrime.** With the rule "outstandings Tally → App" on, QuickApp replaces a mapped retailer's pending amount with TallyPrime's balance on each sync. A TallyPrime that holds only part of the orders gives a lower figure.
- **Duplicate payment collections in QuickApp.** 21 collections with method `TALLY` were inserted on the morning of 11 December, before this PC was first paired; 17 match an existing collection by retailer and amount. They need to be removed on the QuickApp side.
- **The installer is not code-signed,** so Windows SmartScreen warns when it is run.
- **Vouchers moved in Educational mode carry a wrong date** and are suitable for trials only.

## 10. Working on the code

| Task | Command | Folder |
|---|---|---|
| Agent tests | `node --test "test/**/*.test.ts"` | `tally-agent/` |
| Check a TallyPrime without contacting QuickApp | `node src/cli.ts probe` | `tally-agent/` |
| Install the desktop dependencies (once) | `npm run desktop:install` | `tally-agent/` |
| Desktop tests | `npm test` | `tally-agent/desktop/` |
| Walk-through with simulated cloud and TallyPrime | `npm run smoke:classic` | `tally-agent/desktop/` |
| Build the installer | `npm run dist:win` | `tally-agent/desktop/` |
| Backend database tests | `bash supabase/tests/tally/run_local.sh` (needs local PostgreSQL binaries) | repository root |

Rules that keep the integration safe:

- **Try new TallyPrime requests on a test company first.** A request naming an object type TallyPrime does not know opens an error window there and stops its HTTP server answering until someone closes it. Record the result in `schema.ts`.
- **Keep credentials out of files and logs.** The device token lives only in the main process and in `credential.dat`, encrypted by Windows.
- **Keep customer data out of the repository.** Test data is invented; the earlier-records export stays in the connector's data folder.
- **Never re-send a voucher whose answer was lost.** It may already be in TallyPrime.
