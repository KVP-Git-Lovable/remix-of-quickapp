# QuickApp Tally Connector — agent core

The Windows agent that sits between the QuickApp backend (Supabase Edge
Functions) and TallyPrime on the same computer. This folder is the core, which
runs from the command line. The Windows desktop application built on the same
core (Electron, with an installer) is in [`desktop/`](desktop/README.md).

No dependencies to install. It needs Node.js 22.18 or newer (developed on
Node 24), which runs the TypeScript sources directly.

This file was written for version 0.1.0 and describes the `PULL_MASTERS` job
of the hardened backend. What was added since (the deployed cloud's jobs,
earlier records, the sync scope) is in `docs/tally/quickapp-tally-changes.md`
and `docs/tally/quickapp-tally-connection-guide.md`.

## What it does

1. `pair` exchanges a one-time pairing code for a device credential and stores
   it encrypted with Windows DPAPI (current Windows user).
2. `run` repeats every 30 seconds: identify the open Tally company, send a
   heartbeat, and — only when the company matches the one the agent is bound
   to — poll for `PULL_MASTERS` jobs, read masters from TallyPrime, deliver
   them in batches of up to 500, and acknowledge the job.

## Configuration

Create `%APPDATA%\QuickAppTallyConnector\config.json`:

```json
{
  "supabaseUrl": "https://<project-ref>.supabase.co",
  "apiKey": "<the project's public anon key, if the gateway requires one>",
  "tallyPort": 9000,
  "tallyCompanyName": null
}
```

- `supabaseUrl` is required. It must be `https://` unless it is on this machine.
- `tallyCompanyName` is needed only when several companies are open in TallyPrime.
- Every setting also has an environment variable (`QTC_SUPABASE_URL`,
  `QTC_SUPABASE_ANON_KEY`, `QTC_TALLY_PORT`, `QTC_TALLY_COMPANY`,
  `QTC_DATA_DIR`, `QTC_LOG_LEVEL`, …); see `src/config.ts`.
- The device credential is never placed in this file. It lives in
  `credential.dat`, encrypted; `state.json` holds only the agent and tenant ids.

## Running

In TallyPrime: F1 (Help) > Settings > Advanced Configuration, enable the HTTP
server on port 9000 (menu wording can differ between releases), and open the
company.

```powershell
node src/cli.ts probe --raw
```

Needs no `config.json` or Supabase settings; it defaults to
`http://localhost:9000` (`tallyPort` / `QTC_TALLY_PORT` to change it).
Checks TallyPrime only (nothing is sent to QuickApp): connectivity, open
companies and their GUIDs, and master counts. **Run this first on every new
TallyPrime computer**, with a person at the screen — see "TallyPrime
compatibility" below. `--raw` prints company and master names; do not paste
that output into tickets, fixtures or chats.

```powershell
node src/cli.ts pair
```

Asks for the pairing code generated in Admin > Tally Connector.

```powershell
node src/cli.ts run
```

Starts the agent. Stop with Ctrl+C. Then queue "Pull Masters" in the Admin page.

```powershell
node src/cli.ts status
```

```powershell
node src/cli.ts unpair
```

Logs go to the console and `%APPDATA%\QuickAppTallyConnector\logs`. Credentials
and pairing codes are masked before a line is written.

## Tests

```powershell
node --test "test/**/*.test.ts"
```

All HTTP is mocked (an in-memory backend and an in-memory TallyPrime); the only
real system call is a DPAPI encrypt/decrypt round trip.

The desktop application has its own tests: `npm run desktop:test`.

## TallyPrime compatibility

Status as of 2026-12-10. The full list, with the exact XML, is the header of
`src/tally/schema.ts`; that file is the single place where these assumptions
live. "Observed" means seen on **one** TallyPrime installation (one company
open, port 9000, release not recorded). Do not assume every installation
behaves the same: run `probe --raw` on each new one before pairing.

**Observed on the tested installation**

- TallyPrime answers on `http://localhost:9000`; a plain GET returns
  "TallyPrime Server is Running".
- UTF-8 requests are accepted; answers are UTF-8, gzip-compressed.
- The `Company` collection returns the open company with a `GUID` (textual
  UUID form). The agent and backend treat it as an opaque string.
- `Group`, `Ledger`, `StockItem` and `Godown` collections return `GUID`,
  `PARENT` and `ALTERID` for every object.
- The `Unit` collection is accepted but was empty.
- A request naming an object type TallyPrime does not know opens an **Error
  window in TallyPrime and stops its HTTP server answering until someone
  closes the window**. The agent then reports "disconnected" and keeps
  running. Never change the types or methods in `schema.ts` without trying
  them on a test company first.

**Not yet verified**

- The fields of unit objects (none existed).
- Tax-ledger classification on real data (no ledger under "Duties & Taxes").
- Several companies open at once, and no company open.
- What TallyPrime does when asked for a company that is not open. The agent
  re-reads the company GUID before and after each pull for this reason.
- TallyPrime's error documents (`STATUS` 0, `LINEERROR`): handled as Tally
  documents them, never produced by the tested instance.
- Names with non-ASCII characters; large companies; TallyPrime while a user
  is working in it; reading the TallyPrime release (not sent in the heartbeat).

**Depends on the TallyPrime release or company configuration**

- Whether the HTTP server is enabled and on which port.
- Godowns, units and stock items exist only where inventory features are
  used; empty collections are normal.
- Master GUIDs started with the company GUID here; imported or migrated data
  may not, so the agent does not rely on it.
- Tax ledgers are recognised by the group name "Duties & Taxes"; a renamed
  group is not handled.
- Tally.ERP 9 is not targeted.

Test fixtures use invented companies and identifiers only. Never copy real
company names, GUIDs, ledgers or credentials into the repository.

## Layout

```
src/config.ts        settings and validation
src/logger.ts        logging with credential redaction
src/tokenStore.ts    credential storage (DPAPI now, Electron safeStorage adapter ready)
src/state.ts         non-secret pairing state
src/apiClient.ts     pair / heartbeat / poll / ack, with response validation
src/tally/           XML reader, request builder, HTTP client, company, masters
src/jobs/pullMasters.ts   the PULL_MASTERS job
src/agent.ts         the heartbeat -> poll -> process cycle (reports events to its host)
src/service.ts       AgentService: start / stop / pair / settings / status for a host application
src/activity.ts      outcomes of processed jobs (no accounting data)
src/logSinks.ts      log file and in-memory log buffer
src/cli.ts           command-line host
desktop/             Electron desktop application (its own package and dependencies)
```

There is one synchronisation implementation. The command line drives
`TallyAgent` directly; the desktop application drives the same `TallyAgent`
through `AgentService`.
