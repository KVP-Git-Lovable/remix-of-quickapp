# QuickApp Tally Connector — desktop application

The Windows desktop application for the Tally connector. It is a window and a
tray icon around the agent core in the parent folder: pairing, heartbeat,
polling, Pull Masters and acknowledgement are the core's code, not a copy.

## Commands

Run these in `tally-agent/` (each is also available here without the
`desktop:` prefix).

| Command | What it does |
| --- | --- |
| `npm run desktop:install` | Installs Electron, electron-builder and TypeScript into `desktop/node_modules` and downloads the Electron runtime. Needed once. |
| `npm run desktop:dev` | Builds and opens the application from source. |
| `npm run desktop:build` | Compiles the TypeScript into `desktop/dist`. |
| `npm run desktop:test` | Runs the desktop tests (no Electron needed). |
| `npm run desktop:smoke` | Opens the real application against a mock QuickApp and a mock TallyPrime on this computer and walks through every screen. |
| `npm run desktop:dist:win` | Builds `desktop/release/QuickApp-Tally-Connector-Setup.exe`. |

Nothing is installed globally. `npm run typecheck` in `desktop/` type-checks
the core and the desktop sources together.

To try the application without a deployed backend:

```powershell
npm run desktop:mock
```

It prints an address and a pairing code. Put the address in the settings file
of a scratch data folder (`{"supabaseUrl": "http://127.0.0.1:54999"}` in
`config.json`, with `QTC_DATA_DIR` pointing at that folder) and pair with the
code. Without any backend the application still opens and reports "Not
paired"; **Test Tally Connection** works on its own.

## QuickApp Cloud address

The person installing the connector types only the pairing code. The address
of the QuickApp backend is part of the build:

- `app.config.json` holds it (`supabaseUrl`). It is the same Supabase project
  the QuickApp web application uses.
- `QTC_BUILD_SUPABASE_URL` overrides it for one build, for example a staging
  installer.
- The build fails if the address is not a valid `https://` address.
- A `supabaseUrl` in the data folder's `config.json` takes its place on that
  computer. That is for development and testing; the window cannot set it.
- With an empty `supabaseUrl` in `app.config.json` the pairing screen and
  Settings ask for the address instead.

The agent name is not asked at pairing either. It defaults to "QuickApp Tally
Connector" and can be changed in Settings.

## How it is put together

```
src/main/        main process
  main.ts          entry point
  bootstrap.ts     wires Electron to the controller: window, protocol, tray, quit
  controller.ts    everything the window and tray can ask for (no Electron imports)
  ipc.ts           IPC handlers: sender check, payload validation
  security.ts      window options, content security policy, navigation and request rules
  appConfig.ts     the QuickApp Cloud address built into this build
  tray.ts          tray menu
  connectionMonitor.ts  when a connection problem is reported, and when it is over
  autostart.ts     Start with Windows
  preferences.ts   desktop.json
src/preload/     preload.cts: the only bridge, exposes window.qtc
src/renderer/    index.html, styles.css, renderer.ts (no framework, no Node.js)
src/shared/      IPC contract, validation and status wording used by both sides
scripts/         build, icons, mock backend, smoke walk-through
test/            node:test suites with fake window / tray / IPC
```

The build has no bundler: `scripts/build.mjs` strips the TypeScript types with
Node itself and writes `dist/`, which mirrors the `tally-agent` folder so the
core's files are used as they are.

## Connection alerts

When synchronising stops, the user is told in the Windows notification panel
and in a banner across the window, and told again when it works. The rules are
in `src/main/connectionMonitor.ts`, the words in `src/shared/alerts.ts`.

- A problem is reported once, after it has lasted a minute: a lost internet
  connection or a busy TallyPrime often passes by itself. That TallyPrime or
  its company was closed while synchronising worked is certain and is reported
  after eight seconds. A replaced pairing is reported at once, a stopped agent after three seconds (a restart after a
  change of settings is shorter than that).
- If the cause changes while the connection is down, the new cause is reported
  too, again after a minute. The duration in the "restored" message counts from
  the start of the interruption.
- Disconnecting the computer on purpose and exiting are not interruptions.
  Time during which the computer slept does not count.
- Every alert is also a line in the log.
- QuickApp is told the same (`src/main/connectionReporter.ts`, Edge Function
  `tally-agent-status`), so that it can tell people who are not at this
  computer: at once when something changes, and every 40 seconds as a sign of
  life. That the computer itself is off is found by QuickApp when the reports
  stop. A QuickApp without that function is asked again every ten minutes;
  nothing that goes wrong with a report affects synchronising.

## Security

- The window runs with `contextIsolation`, `sandbox` and `webSecurity` on and
  `nodeIntegration` off. It loads only `app://ui/…`, served from the packaged
  files; every other request, navigation, new window, `<webview>` and
  permission is refused. The content security policy allows the application's
  own scripts and styles and nothing else.
- The window talks to the main process through ten request channels and two
  event channels (`src/shared/ipc.ts`). Each request is checked for its sender
  (this application's own window, top frame, `app://ui`) and its payload.
- The device token is created by QuickApp at pairing, encrypted with Electron
  `safeStorage` (Windows DPAPI) and written to `credential.dat`. It is never
  sent to the window, never logged and never written anywhere else. If the
  operating system cannot encrypt, pairing is refused before the pairing code
  is used.
- Log lines are redacted by the core's logger and again before they reach the
  window.
- The installed program has developer tools disabled and its Electron fuses
  set so that it cannot be run as a plain Node.js runtime.

## Data on the computer

Everything is in `%APPDATA%\QuickAppTallyConnector` (shared with the
command-line agent):

| File | Contents |
| --- | --- |
| `config.json` | Tally port, agent name (and, for testing only, another QuickApp address) |
| `desktop.json` | Automatic startup, minimize to tray, welcome seen |
| `credential.dat` | The encrypted device token |
| `state.json` | Agent id, tenant id, bound Tally company |
| `activity.json` | Outcomes of the last 200 jobs (counts and errors, no accounting data) |
| `logs/` | One log file per day |

Electron keeps its own profile (caches, and the `Local State` file that holds
the key `safeStorage` encrypts with) in `%APPDATA%\QuickApp Tally Connector`.
If that folder is deleted, `credential.dat` can no longer be decrypted and the
computer has to be paired again.

Uninstalling removes the program, its shortcuts, its entry in Windows'
installed-apps list and the copy of the installer that electron-builder keeps
in `%LOCALAPPDATA%\quickapp-tally-connector-updater` (`build/installer.nsh`
does the last part). It leaves both folders above, so installing again does
not require pairing again.

A credential stored by the command-line agent uses a different encryption
scheme and is not read by the desktop application: pair again from the
application.

## Installer and code signing

`electron-builder.yml` builds an NSIS installer (per-user, with a choice of
folder, desktop and Start Menu shortcuts and an uninstaller). It is not
signed, so Windows SmartScreen will warn about it. To sign a release, set
`CSC_LINK` and `CSC_KEY_PASSWORD` in the environment of the build machine, or
configure `win.signtoolOptions` / `win.azureSignOptions`. Do not put a
certificate or password in the repository.

The first installer build downloads NSIS from electron-builder's release host.

### Offering an installer for download

QuickApp's Tally Connector page (Connection & Pairing, card "TallyPrime
setup") offers the newest installer to system administrators. It reads the
private storage bucket `tally-connector` of the QuickApp project and takes the
file with the highest version in its name. To release a version, upload
`release/QuickApp-Tally-Connector-Setup.exe` to that bucket under the name
`QuickApp-Tally-Connector-Setup-<version>.exe`, for example
`QuickApp-Tally-Connector-Setup-0.7.0.exe` (Supabase dashboard, Storage). Files
with any other name are ignored by the page. The installer is not kept in the
repository: it is larger than GitHub's limit of 100 MB for a file.

The bucket takes files up to 300 MB. The project's own upload limit (Supabase
dashboard, Storage, Settings) is 300 MB as well; it can never be set below a
bucket's limit, and only an Owner or Administrator of the Supabase
organisation can change it. A Developer of the organisation can upload a
file. An installer over 300 MB needs both limits raised, the project's first.
