# Connecting QuickApp Cloud to TallyPrime with the QuickApp Tally Connector

This guide explains how QuickApp (in the cloud) and TallyPrime (on a Windows PC) are connected through the QuickApp Tally Connector, a Windows application installed from one `.exe`. It covers the architecture, the complete setup process, what is synchronised, and how to diagnose problems.

It describes connector version 0.4.0 and the QuickApp cloud as deployed on 11 December 2026. It contains no credentials and no customer data.

## 1. Summary

- TallyPrime runs on a local PC and cannot be reached from the internet. QuickApp runs in the cloud and never calls TallyPrime directly.
- The connector is a small Windows application on the Tally PC. It makes outgoing HTTPS calls to QuickApp, asks for work, and talks to TallyPrime on `localhost`.
- QuickApp places every piece of work in a queue. The connector collects jobs, does them in TallyPrime, and reports each result back.
- A one-time pairing code from the QuickApp admin page links one connector to one QuickApp company. After pairing, the connector binds itself to the Tally company that is open and refuses to work with any other.

## 2. Architecture

```
 +-----------------------------+            +----------------------------------------------+
 |  QuickApp users (browser)   |            |  QuickApp Cloud (Supabase)                   |
 |  - sales, orders, receipts  |   HTTPS    |                                              |
 |  - Admin > Tally Connector  +----------->|  Database                                    |
 +-----------------------------+            |   tally_agents          one row per connector|
                                            |   tally_sync_queue      the job queue        |
                                            |   tally_masters_cache   copy of Tally masters|
                                            |   tally_entity_mappings ledger / tax mapping |
                                            |                                              |
                                            |  Edge Functions                              |
                                            |   tally-enqueue     browser adds a job       |
                                            |   tally-agent-pair  code -> device credential|
                                            |   tally-agent-poll  heartbeat + claim jobs   |
                                            |   tally-agent-ack   result of one job        |
                                            +-----------------------^----------------------+
                                                                    |
                                          outgoing HTTPS only       |  Bearer device credential
                                          (no inbound port opened)  |
 +------------------------------------------------------------------+----------------------+
 |  Windows PC running TallyPrime                                                          |
 |                                                                                         |
 |  +---------------------------------------------+        +---------------------------+   |
 |  | QuickApp Tally Connector (.exe, Electron)   |  HTTP  | TallyPrime                |   |
 |  |                                             |  XML   |  HTTP server on           |   |
 |  |  Window (sandboxed): dashboard, history,    +------->|  localhost:9000           |   |
 |  |   logs, settings. Never sees the credential.|<-------+  the company that is open |   |
 |  |  Main process: agent core                   |        +---------------------------+   |
 |  |   pair -> poll -> process -> acknowledge    |                                        |
 |  |  Credential: encrypted by Windows (DPAPI)   |                                        |
 |  +---------------------------------------------+                                        |
 +-----------------------------------------------------------------------------------------+
```

### 2.1 Components

| Component | Where it runs | Role |
|---|---|---|
| QuickApp web app | Browser | Business data entry. The admin page `Admin > Tally Connector` (`/admin/connectors`) manages pairing, sync rules, mappings and shows the queue. |
| Job queue (`tally_sync_queue`) | Cloud database | One row per job, with direction, record type, payload, status and Tally's answer. |
| Edge Functions | Cloud | The only doors into the queue: one for the browser, three for the connector. |
| Connector | Tally PC | Collects jobs, reads from and writes to TallyPrime, reports results. |
| TallyPrime | Tally PC | The books. Reached only on `localhost` through its XML-over-HTTP interface. |

### 2.2 Why it is built this way

- **TallyPrime stays private.** No router or firewall change is needed, because the connector only makes outgoing calls.
- **A queue survives outages.** If the PC, TallyPrime or the internet is down, jobs wait in the cloud and are done later.
- **Every job has a visible result.** The queue row keeps the status and TallyPrime's own answer, so nothing is assumed to have worked.

### 2.3 One cycle of the connector

The connector repeats this cycle at the interval set in QuickApp (5, 30 or 300 seconds):

1. Ask TallyPrime which company is open. If TallyPrime is closed, or another company is open, stop here and do not contact QuickApp.
2. Call `tally-agent-poll`. This is both the heartbeat and the request for work; it returns up to 10 claimed jobs and the current sync rules.
3. Process the jobs one at a time against TallyPrime.
4. Call `tally-agent-ack` once per job with `synced` or `failed` and TallyPrime's answer.
5. If an `earlier-records.json` file is present, send a few of its records (section 7).

A claimed job that is not acknowledged is handed out again by QuickApp after five minutes.

### 2.4 Job types

| Direction | Record type | What the connector does (default scope) |
|---|---|---|
| Tally → QuickApp | `RUN_SYNC`, `PULL_MASTERS`, `PULL_OUTSTANDING` | Reads ledgers with closing balances, and units, and uploads up to 500 records per job. |
| QuickApp → Tally | `LEDGER` | Creates or updates a retailer's ledger under `Sundry Debtors`. |
| QuickApp → Tally | `STOCK_ITEM` | Creates the product's unit if TallyPrime does not have it. The stock item itself is not sent. |
| QuickApp → Tally | `SALES_VOUCHER` | Posts an order that has no item lines and no discount. |
| QuickApp → Tally | `RECEIPT_VOUCHER` | Posts a receipt for a retailer whose ledger is in TallyPrime. |

Section 5 describes the scope and how to widen it.

### 2.5 Safety rules built into the connector

- A job is reported as `synced` only when TallyPrime's own import counters say the record was stored. An HTTP 200 answer alone is not treated as success.
- The connector never writes into a company other than the one it bound itself to at first use (matched by the company's GUID, not its name).
- If TallyPrime cannot be reached, the job is left alone and QuickApp sends it again later.
- A voucher whose answer was lost is reported as failed with the note "may or may not have been saved" and is never re-sent automatically.
- A record outside the sync scope is never sent. QuickApp is told why, with a reason that begins "Outside this connector's sync scope".
- The connector creates only what a job names and TallyPrime reports missing: a product's unit, the sales ledger of an order (under `Sales Accounts`), and the party ledger of an order that carries the party's details. A receipt's party is never created.
- Vouchers are not read from TallyPrime.

### 2.6 Security

- The pairing code works once. Redeeming it creates the device credential.
- The cloud stores only a SHA-256 hash of the credential.
- On the PC the credential is encrypted by Windows (DPAPI, through Electron `safeStorage`) in `credential.dat`. It is never shown, never logged, and never passed to the application's window.
- The window is sandboxed and reaches the main process only through validated channels.
- The installer contains no credential and no customer data.

## 3. Before you start

| Requirement | Detail |
|---|---|
| Windows PC | The PC where TallyPrime runs, with internet access. |
| TallyPrime | Open, with the target company loaded, and its HTTP interface enabled (section 4.1). |
| TallyPrime licence | A licensed TallyPrime for real books. In Educational mode TallyPrime accepts vouchers only on the 1st, 2nd and last day of a month; the connector then moves a voucher to the nearest of those days (section 5.2). |
| QuickApp account | A system administrator account, to open `Admin > Tally Connector`. |
| Masters in TallyPrime | The cash or bank ledger named by receipts (`Cash`). Units and the `Sales` ledger are created by the connector when they are missing. |
| Installer | `QuickApp-Tally-Connector-Setup.exe` (built into `tally-agent/desktop/release/`). |

Start with a test company in TallyPrime, and take a TallyPrime backup before connecting a company with real books.

## 4. Setup, step by step

### 4.1 Prepare TallyPrime

1. Open TallyPrime and load the company that QuickApp should work with.
2. Enable TallyPrime's HTTP interface. In most releases this is under `F1: Help > Settings > Connectivity > Client/Server configuration`: set "TallyPrime acts as" to `Both` (or `Server`), enable ODBC, and keep the port at `9000`. Menu names can differ between releases.
3. Restart TallyPrime if it asks, and load the company again.
4. Check that the cash or bank ledger used for receipts exists.

### 4.2 Install the connector

1. Run `QuickApp-Tally-Connector-Setup.exe` on the Tally PC. It installs for the current Windows user and needs no administrator rights.
2. The installer is not code-signed, so Windows may show a SmartScreen warning. Choose "More info", then "Run anyway".
3. The application is installed to `%LOCALAPPDATA%\Programs\QuickApp Tally Connector` and opens on its "Get Started" screen.

Installing a newer version over an older one keeps the pairing and the history.

### 4.3 Generate a pairing code in QuickApp

1. Sign in to QuickApp as a system administrator and open `Admin > Tally Connector`.
2. On the "Connection & Pairing" tab, press "Generate pairing & token".
3. A dialog shows a pairing code (`TALLY-` followed by 12 letters and digits) and an agent token. Only the pairing code is needed. Do not copy the agent token anywhere.

Pressing "Regenerate pairing & token" later cancels the connected PC's credential immediately. Do this only when you intend to pair again.

### 4.4 Pair the connector

1. In the connector, press "Get Started". An installer built for your QuickApp already contains the QuickApp Cloud address; if the screen shows a "QuickApp Cloud address" field, enter the address of your QuickApp backend (it starts with `https://`).
2. Enter the pairing code and press "Pair".
3. The connector exchanges the code for its credential, stores it encrypted, and starts the agent.
4. On its first cycle the connector binds itself to the company open in TallyPrime.

### 4.5 Verify the connection

| Where | What you should see |
|---|---|
| Connector dashboard | "QuickApp Cloud" and "TallyPrime" both connected, and a recent "Last heartbeat". |
| Connector "Sync Activity" | A finished job after the first sync. |
| QuickApp admin page | The agent shown as online. |

Then press "Run Sync Now" on the admin page. The connector reads TallyPrime's masters and balances, and the "Ledger & Tax Mapping" tab fills with ledger names from TallyPrime.

### 4.6 Configure the sync in QuickApp

- **Bidirectional Sync Rules:** switch each direction on or off and set the sync interval. The connector follows these rules on its next poll.
- **Ledger & Tax Mapping:** map QuickApp's posting roles and GST rates to ledger names from TallyPrime.
- **Sync Queue & Logs:** every job with its status and TallyPrime's answer.

## 5. What is synchronised

### 5.1 The sync scope

The connector synchronises four kinds of data. This is its default scope, `core`.

| Data | QuickApp → Tally | Tally → QuickApp |
|---|---|---|
| Retailers | Name, GSTIN, state, phone and address become a ledger under `Sundry Debtors`, when QuickApp queues a new or changed retailer. | The ledger and its closing balance are read on each sync job. QuickApp stores them and sets the retailer's pending amount when the ledger is mapped to the retailer. |
| Units | A product's unit is created in TallyPrime when it is missing. | Units are read on each sync job. |
| Orders without item lines and without a discount | Posted as a Sales voucher: party ledger, voucher number, total and narration. | Not available (see below). |
| Payment collections | Posted as a Receipt voucher for a retailer whose ledger is in TallyPrime: party credit, cash or bank debit, amount, date, voucher number, narration. | Not available (see below). |

Everything else stays out: stock items, godowns, closing stock, orders with item lines, orders with a discount, and ledgers outside `Sundry Debtors`. QuickApp's queue shows such a job as failed with the reason "Outside this connector's sync scope".

To switch every job type back on, set `"syncScope": "full"` in `config.json` in the data folder and restart the connector.

### 5.2 TallyPrime in Educational mode

A TallyPrime without a licence takes vouchers only on the 1st, 2nd and last day of a month. The connector always sends a voucher on its own date first. Only when TallyPrime refuses that date does it send the voucher again on the nearest of the 2nd and the last day of the same month. The voucher's own date is added to the narration ("Original date: 14-Jul-2026") and reported to QuickApp.

A licensed TallyPrime never refuses a date this way, so its vouchers keep their dates. Vouchers moved in Educational mode carry a wrong date and are suitable for trials only.

### 5.3 What cannot flow from TallyPrime to QuickApp

The QuickApp cloud that is deployed today accepts only masters from the connector. This sets three limits that the connector cannot lift:

- **A ledger created in TallyPrime does not become a retailer.** The cloud stores it in its copy of Tally's masters and nothing more.
- **A Sales voucher entered in TallyPrime does not become an order.** The cloud has no intake for sales vouchers.
- **A Receipt entered in TallyPrime does not become a payment collection.** The cloud has an intake for receipts, but the connector does not read vouchers from TallyPrime: that request has never been tried on a real TallyPrime, and a receipt that arrives in QuickApp this way could be queued back to TallyPrime as a second receipt.

The first two need a change to the QuickApp backend. The third needs a trial on a test company and a rule in QuickApp that keeps Tally's receipts out of the queue.

### 5.4 Other limits

- Automatic sync requests have so far been observed only while the QuickApp admin page is open. "Run Sync Now" always works.
- Only one connector can use an agent's credential. Pairing a second connector with the same agent cancels the first one, which then shows "QuickApp no longer accepts this agent's credential".
- Two connectors paired for the same QuickApp company take jobs from the same queue, so each job reaches only one of the two TallyPrime companies.

## 6. Daily operation

| Screen | Use |
|---|---|
| Dashboard | Connection status of QuickApp Cloud and TallyPrime, last heartbeat, last synchronisation, "Start Agent" / "Stop Agent", "Test Tally Connection". |
| Sync Activity | Each job this PC handled, with attempts, status and error details. |
| Logs | Live log; complete daily files are in the data folder. |
| Settings | Tally HTTP port, agent name, "Start with Windows", "Minimize to system tray", and "Disconnect this computer". |

Keep TallyPrime open with the bound company loaded. While it is closed, or another company is open, the connector waits and takes no jobs.

Files on the PC, all under `%APPDATA%\QuickAppTallyConnector`:

| File | Content |
|---|---|
| `config.json`, `desktop.json` | Settings |
| `state.json` | Which agent and QuickApp company this PC is paired with, and the bound Tally company |
| `credential.dat` | The encrypted device credential |
| `activity.json` | Sync history shown in the application |
| `logs\agent-YYYY-MM-DD.log` | Daily log (no credentials) |
| `earlier-records.json`, `earlier-records.progress.json` | Optional import of earlier records (section 7) |

## 7. Records queued before this PC was paired

QuickApp never hands a finished queue row out again. Records that were queued and finished before a connector was paired (for example by another connector) therefore do not arrive on their own, and re-queuing them would require a change in the database.

The connector can send them itself:

1. An administrator exports the queue's payloads with a read-only query into `earlier-records.json`. The file names the QuickApp company it belongs to; a file for another company is refused.
2. The file is placed in `%APPDATA%\QuickAppTallyConnector`.
3. The connector sends the records to TallyPrime in order: ledgers, units, orders, receipts. It uses the same code, the same scope and the same safety rules as for queue jobs.
4. QuickApp is told nothing: no acknowledgement is sent and the database stays unchanged.
5. The result of each record is saved in `earlier-records.progress.json`. A stored record is never sent twice. A refused record is tried again each time the agent starts. A record outside the scope is marked as skipped and looked at again at each start. A voucher whose answer was lost is never re-sent.

The export contains customer data. Keep it out of the source repository and delete spare copies.

## 8. Troubleshooting

| Symptom | Cause | What to do |
|---|---|---|
| "QuickApp returned HTTP 404" | Connector older than 0.2.0 against a cloud without the heartbeat function | Install the current version. |
| "QuickApp no longer accepts this agent's credential. Pair the agent again." | "Regenerate pairing & token" was pressed, or another program paired with the same agent | Generate a pairing code and pair again. Make sure only one connector is in use. |
| TallyPrime shows as disconnected | TallyPrime is closed, or its HTTP interface is off or on another port | Open TallyPrime, check section 4.1 and the port in Settings, then "Test Tally Connection". |
| "A different company is open in TallyPrime than the one this agent is paired for" | Another company is loaded | Load the bound company. To switch companies, disconnect this computer and pair again. |
| "Outside this connector's sync scope: …" | The record is not one of the four kinds in section 5.1 | Nothing. To send it, widen the scope (section 5.1). |
| "Ledger '…' does not exist!" on a receipt | The retailer's ledger is not in TallyPrime | Sync the retailer first. |
| "The unit could not be created: …" | TallyPrime refused the unit | Create the unit in TallyPrime by hand. |
| "Voucher date is missing for: … voucher" | TallyPrime refused the voucher's own date and the replacement dates | Check the company's financial year and "books beginning from" date. |
| "The voucher may or may not have been saved" | TallyPrime did not answer in time | Look for the voucher in TallyPrime before queuing it again. |
| A job stays pending in QuickApp | The connector is stopped, or TallyPrime is closed | Start the agent and open TallyPrime. |

TallyPrime's own view of refused imports is under `Alt+Y (Data) > All Exceptions`.

## 9. For developers

| Item | Location |
|---|---|
| Agent core (Node + TypeScript, no dependencies) | `tally-agent/src/` |
| Desktop application (Electron) | `tally-agent/desktop/` |
| Cloud contract client | `tally-agent/src/apiClient.ts` |
| Queue jobs of the deployed cloud | `tally-agent/src/jobs/classic.ts` |
| TallyPrime XML: assumptions and verification status | `tally-agent/src/tally/schema.ts` |
| Import XML for masters and vouchers | `tally-agent/src/tally/import.ts` |
| Earlier-records import | `tally-agent/src/backlog.ts` |
| Admin page | `src/pages/admin/TallyConnector.tsx` |

| Task | Command |
|---|---|
| Agent tests | `node --test "test/**/*.test.ts"` in `tally-agent/` |
| Desktop tests | `npm test` in `tally-agent/desktop/` |
| Walk-through against simulated cloud and TallyPrime | `npm run smoke:classic` in `tally-agent/desktop/` |
| Build the installer | `npm run dist:win` in `tally-agent/desktop/` |

The connector speaks two cloud contracts and detects which one applies:

- **Deployed today ("classic"):** `tally-agent-pair`, `tally-agent-poll`, `tally-agent-ack`. Polling is the heartbeat, and the connector binds the Tally company locally.
- **Hardened backend (in this repository, not deployed):** adds `tally-agent-heartbeat`, binds the company by GUID in the cloud, stores pairing codes as hashes, and limits the browser to three manual commands. Its deployment sequence is in `staging-deployment.md`.

Verification status: ledgers, units, the sales ledger, orders without item lines, receipts, the Educational-mode date handling and the reading of ledger balances have run against one real TallyPrime, in Educational mode. Stock items, orders with item lines and a licensed TallyPrime are verified only against the simulated TallyPrime used by the tests.

What was built and changed in the repository is described in `quickapp-tally-changes.md`.

## 10. State of the first installation (11 December 2026)

- Connector 0.4.0 is installed on the Tally PC and paired. TallyPrime there is in Educational mode.
- The earlier records were sent after pairing: 135 retailer ledgers, the units `kg` and `Grams`, the `Sales` ledger, 29 orders and 21 receipts. 45 of the 50 vouchers are on a moved date. 16 orders were skipped by the scope (14 with item lines, 2 with a discount).
- The balances read back from TallyPrime match those vouchers exactly. The Day Book itself has not been looked at.
- A second connector had paired with the same agent earlier that day; pairing this PC cancelled its credential.
- QuickApp holds 21 payment collections with method `TALLY`, inserted that morning before this PC was first paired, so by a connector that reads receipts from TallyPrime (this one does not). 17 of them match an existing collection by retailer and amount. They are still there.


