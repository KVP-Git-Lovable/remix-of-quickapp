# QuickApp QA Console

A Windows desktop program that runs on your PC only. It shows the Playwright tests of the app in plain words, runs a check before development code goes to the main branch, lets you decide what happens with each failure, and keeps a permanent record of everything.

Everything it does happens on this PC: the tests run against a local test database in Docker and a test copy of the app. It uses no GitHub Actions, no cloud service and no paid test service. The only thing that can cost anything is your Claude allowance, and Claude Code starts only when you press a button (see "Your Claude allowance").

## Opening it

From the project folder, the first time:

```powershell
cd qa-console
npm install
npm run dev
```

After that, `npm run dev` in `qa-console` opens it.

To have it in the Start menu instead, build the installer once with `npm run dist:win` in `qa-console`, then run `qa-console\release\QuickApp-QA-Console-Setup.exe`. The installed program opens the project folder the installer was built from. If that folder is no longer there (it was moved, or the program was installed on another PC), every screen shows **Choose the project folder**, and the Settings screen has the same button.

## Before the first check (once)

1. **Docker Desktop** must be installed and running. The local test database runs in it. The side bar shows whether Docker runs.
2. **In the project folder**, `npm install` must have been run, and once `npx playwright install chromium` (the browser the tests use).
3. **Settings screen.** Check the project folder and the main branch. The main branch is the one approved code is pushed to; it starts as `tally_connector`. The development branch is whatever branch the project folder is on, unless you name another one. Choose a backup folder for the daily copy of the record.
4. **Claude Code.** Open a terminal and run `claude auth login` once; at its prompt paste the code the browser page shows. If you have a setup token (made with `claude setup-token`) instead, store it in the Windows variable `CLAUDE_CODE_OAUTH_TOKEN` for your user and open the console again; never put a token in a file of the project. Claude Code is needed for Approve (a fix), for new tests and for "Test is wrong". Everything else works without it.
5. **Git's sign-in to GitHub.** The final Approve pushes with git as it is set up on this PC. If git has no saved sign-in for GitHub yet, Git's own sign-in window appears at the first push; the console never sees that sign-in.

## The window

The side bar on the left lists the sections. Under them it shows the two branches and how many commits wait for the main branch, whether Docker, Playwright and Claude Code are ready, and the **Look again** button, which asks the server and reads the project folder again.

| Section | What it is for |
| --- | --- |
| Test cases | One list of every Playwright test: its name, area, latest result and your decision. The counts at the top are also filters, next to a search box and the choices for area, result and decision. Selecting a row opens its details beside the list: what the test does, what it expects, which pages and files it touches, the latest result, and for a failure the screenshot, the video and the step trace. |
| Check | The **Run check** button and the five steps of a check as they happen. |
| Fix | The fix or repair that is open, if any: what changed, before and after, and the new results. |
| Final Approve | What still stands in the way of the push, and the push itself. |
| Records | Everything that happened, with search, export and the daily copy. |
| Settings | Project folder, branches, backup folder. |

"What the test does" and "what it expects" are read from the test's own code and put into plain words. Comments in a test are used as they are written.

## A check

The console tells you when the development branch has commits the main branch does not have and they have not been checked. A check starts only when you press **Run check**. It runs in this order:

1. **Free checks**: type check, lint, build and unit tests. If one fails, the check shows it and waits until you say continue.
2. **Local test database and test copy**: the console starts the local test database (`npm run e2e:start`, which fills it with invented records each time) and builds the test copy of the app (`npm run e2e:build`). Then it checks the safeguards itself, before any test runs:
   - the database's address is on this PC;
   - the test copy was built in this check;
   - no built file names the live backend;
   - the tests open the app on this PC;
   - `e2e/fixtures.ts` still stops every request that leaves this PC, and every test file uses it.

   If one of them does not hold, the check ends and no test runs.
3. **Existing tests**: every Playwright test in `e2e/` runs against the test copy. Saving a retailer, an order and a payment is tested for real, into the local test database. Ignored tests are left out.

   **The pages your change touches come first.** The console compares your branch with the main branch, works out from the code which pages the changed files reach, and runs the test files that open one of those pages before all the others. Their results are recorded and shown as soon as they are in, while the rest of the app is still being tested; the step then says how they ended, and under **Test cases** they carry the label "Page changed" and stand before the other tests. Every test still runs: the order changes, never the number. A test file is never split, so its tests keep their own order. There is no order to give, and the tests run in one go, when a changed file is used by every page (a style sheet, `src/App.tsx`), when no test opens a changed page yet, or when every test file does.
4. **New tests for the feature**: the console asks for a short description and one area (see "New tests").
5. **Affected pages**: the pages the change reaches, worked out from the code, with the tests that cover each.

**Stop** ends a check where it is. Results recorded up to then are kept. The test database keeps running between checks, so the next one starts faster; **Stop the test database** on the Check screen, or closing the console, stops it.

## New tests

New tests are written for one area of the app per check, and only as far as you approve.

1. You describe in a few sentences what the new feature should do and name its area, for example `payments`.
2. **Playwright's planner agent** looks at the app in the test copy and writes a test plan. The console shows it in plain words: each item with its steps and what it expects.
3. You tick the items that should become tests. You can also have it planned again, with a note on what to do differently.
4. For each ticked item, **Playwright's generator agent** writes one test. The console checks the test before it counts: it must use the project's own helpers (so the rule that stops requests to outside this PC applies), must expect something, and must not hold a sign-in or an address outside this PC. A test that breaks a rule is removed and shown with the reason.
5. Each new test runs **three times**, each time on freshly filled test data. A test that passes and fails on the same code is rejected and shown as unreliable. One that fails three times can be kept: it then shows under Test cases as a failure to decide on.
6. You tick the tests to keep. The approved plan and each kept test are one commit each (`Test plan for payments`, `Add test: <name>`).

The approved plan is kept in `e2e/plans/<area>.md`, the tests in `e2e/generated/<area>/`. An area that already has an approved plan is not planned again unless you choose **Plan again**.

## Deciding on a failure

Every test that failed or could not run has four buttons:

- **Approve**: this one failure is sent to Claude Code, which changes the app. It changes app code only.
- **Decline**: nothing is changed now. The test is shown again in the next check.
- **Ignore**: accepted as it is. The test is not run and not raised again until you press **Un-ignore**.
- **Test is wrong**: Playwright's healer agent repairs the test. It may change how the test finds things on the page, never what the test expects.

Decline and Ignore can be given to several tests at once: tick their rows, type one note if you like, and press **Decline N** or **Ignore N**. Approve and Test is wrong are always for one test at a time.

For a failure, the details show the screenshot and the video of the failed run and the steps Playwright took, with the failed step marked. **Open the full step trace** opens Playwright's own viewer. What was typed into a password field is never shown in the steps. These files are kept in the console's own folder, not in the project.

### Where the buttons are, and a practice run

Approve, Decline, Ignore and Test is wrong unlock only on a test that failed or
could not run in a check. They are on the Test cases screen: at the end of that
test's row, and at the top of its details when you select the test. Tests that
wait for a decision are listed first. On a test that
passed they are shown greyed out, with the reason.

To try them without a real failure, run this in `qa-console`:

```
npm run practice
```

It opens the console on a throwaway copy of the project in which three tests
fail on purpose: one for a fault in the app (for Approve), two for a fault in
the test (for Test is wrong, Decline and Ignore). The title bar says "practice
copy". The copy has a server and a record of its own in
`QuickApp QA Console practice` in your own folder, so nothing you do there
reaches the project folder, GitHub or the real record, also not the final
Approve. Approve and Test is wrong use Claude Code as usual. Do not run a check
in the real console at the same time: both use the same local test database.

`npm run practice -- --fresh` makes the copy anew; `npm run practice -- --remove`
deletes it (not by hand: the copy's `node_modules` is a link to the project's).

## A fix (Approve)

A fix starts only by your Approve, for that one test. There are no automatic fixes.

1. Claude Code reads the failure and changes the app. It gets no tool for running commands.
2. The console looks at every file that differs afterwards. A fix may change app code only: files under `src/`, `index.html` and `public/`. If it touched a test, `supabase/`, `tally-agent/`, a settings file, an `.env` file or anything else, the console puts everything back and says so.
3. The type check runs. If it fails, no test is run.
4. The test copy is built with the change, the test data is filled anew, and the failed test runs again together with the tests for the pages the change reaches.
5. The Fix screen shows each changed file before and after, what Claude Code said, and the new results. You choose:
   - **Accept**: one commit named `Fix: <name of the test>`, holding exactly the changed files.
   - **Try again**: Claude Code gets what happened and your note. At most 5 tries per failure.
   - **Discard**: every changed file is put back.

## A repair (Test is wrong)

1. Playwright's healer agent runs the test, looks at the page and changes the test.
2. The console compares the test before and after. Every expectation must still be there, with the same subject, the same check and the same expected value; no test may be added, removed, renamed or switched off; a failure may not be swallowed. A repair that changes any of this, or touches another file, is put back and shown with the reason.
3. The repaired test runs three times on freshly filled test data.
4. The Fix screen shows the test before and after and the three results. You choose **Accept** (one commit `Repair test: <name of the test>`), **Try again** (at most 5 tries) or **Discard**.

To undo an accepted fix or repair later, revert its commit: `git revert <commit>`. The commit is listed on the test and in the record.

A fix or repair needs the project folder without uncommitted changes of the app or its tests, so that its commit holds only that change.

## The final Approve

The push to the main branch unlocks only when all of this is true:

- One check ran to its end on exactly the commit that would be pushed. A fix, a repair or a new test makes a new commit, so this check is always after the last of them. (The commits a check makes itself, for a plan and for new tests it ran, are covered by that same check.)
- That check ran every test that is not ignored.
- Every one of those tests passed, or failed and was declined by you. A failure you have not decided on blocks the push.
- No file of the app or its tests is changed without a commit, no fix or repair is open, and the main branch has no commit the development branch lacks.

Pressing **Approve: push to …** pushes nothing yet. The console asks the server again and shows exactly what would go: the commits, the files, and what the push sets off (Lovable's deployment of `supabase/functions`, database files). Declined tests are listed in a warning with a tick box you must tick. Only the button in that window pushes.

The push is a plain push of the checked commit. The console never forces a push and never overwrites the main branch. If the main branch moved on the server in the meantime, nothing is pushed.

### Choosing which fixes go

The Final Approve screen lists every fix and repaired test you accepted that the main branch does not have yet, under **Fixes in this push**. Each one goes with the push unless you press **Leave out**; **Put back** reverses that.

- Leaving a fix out adds a commit that undoes it. Nothing is rewritten: the fix stays in the history, and the code that is pushed is without it.
- The code then differs from what was checked, so the push locks until one more full check has run.
- In that check the test the fix was made for does not pass again. Decline or Ignore it there; it is then listed in the warning you confirm before the push.
- A fix that later changes build on cannot be taken out on its own. The console says so and changes nothing.

The window that confirms the push says for each fix whether it goes or was left out.

## The whole app

The **Whole app** screen lists every page of the app, grouped into areas, with the number of tests that open each page. Areas with pages that no test opens come first. It reads the pages from `src/App.tsx` and the tests from Playwright's list. Nothing on it starts Claude or a test.

- **Tick the areas you want next.** The ticks are a list for you, kept on this PC. New tests are still written one area at a time, in a check, after you approve the plan for that area.
- **"plan approved"** marks an area that has a plan in `e2e/plans/`.
- **"not fully testable"** marks pages a browser cannot test, with the reason. The list is in the project's own file, `e2e/qa-project.json`.
- **"Is this project ready?"** shows what the project folder must hold for a check, line by line. It reads files only.

`e2e/qa-project.json` holds what only the project knows: the test users, the pages a browser cannot test, optional area names, and how many test files run side by side (`testsAtATime`, 1 unless proved safe). `HANDOVER.md` describes each key.

### Another project

`HANDOVER.md` says what another QuickApp project needs before the console can check it. `npm run handover -- "C:\path\to\project"` reports what that project lacks and changes nothing; with `--copy` it copies the files that are missing there, and never overwrites, commits or pushes.

## The record

Every check, test result, plan, new test, decision, fix, repair, discard and push is one line in `records.jsonl` in the folder `QuickApp QA Console` in your user folder. Lines are only added, never changed or removed. The console works out what it remembers (ignored tests, earlier fixes, the last full check) from this file each time it starts.

- **Search** on the Records screen: by words, by test, by kind.
- **Export**: the whole record or what fits the search, as a spreadsheet file (CSV) or JSON.
- **Daily copy**: once a day into the backup folder you chose, one file per day. Earlier days are never written over.

No key, token or password is written to the record. What other programs print passes through a filter first, and the test sign-ins of the local database are taken out of every text.

## Your Claude allowance

Running the tests costs nothing. Claude Code is used only for these four things, each started by your click:

| What | Starts of Claude Code |
| --- | --- |
| A test plan for an area | one |
| A new test | one per ticked item of the plan |
| A fix (Approve) | one per try |
| A repair (Test is wrong) | one per try |

To keep this small, the console plans one area per check, asks the planner for at most 6 items, uses an approved plan again instead of planning anew, and shows how long each start took, on the Check screen and in the record.

### Which model does which job

Settings, "Which Claude model does which job", has one choice for each of the four jobs. A stronger model uses more of a Claude plan with every start.

| Job | Model unless you change it |
| --- | --- |
| Writing the plan for an area | Sonnet |
| Writing a test from an approved plan | Sonnet |
| Repairing a test | Sonnet |
| Fixing the app | Fable, the strongest |

These are the models that ran before there was a setting: Playwright's own definitions of its three agents name Sonnet, and a fix ran on the account's own model. A change counts from the next start. The record of each start names the model it ran on.

### What each start used

Every start of Claude is written to the record with what Claude Code itself said it used: the tokens it read, how many of those it read a second time, the tokens it wrote, the number of turns and the model. Tokens are what a Claude subscription counts its allowance in. The Records screen shows the total of the last 7 days at the top, and the chip "Claude use" lists the starts one by one; the export holds the numbers in columns.

- A start that failed or was stopped is recorded too: it counted as well.
- The smallest possible start reads about 31,000 tokens before it does anything.
- The dollar figure is what the same work costs at pay-per-use prices. On a subscription it is not a bill; it is there to compare starts with each other.
- Claude does not publish the plan's limits as numbers. To see what an area takes of your plan, read the usage meter in Claude before and after, and set it against the tokens recorded here.
- Starts made before this was added have no numbers.

## What the console never does

- Fix the app or repair a test by itself.
- Change what a test expects, or weaken, switch off or delete a test to make a run pass.
- Run a test against anything but the test copy on this PC and the local test database.
- Push without the full check, the preview and your confirmation, or with force.
- Work while the project folder is on the main branch.
- Store a sign-in. The test sign-ins are made by `npm run e2e:start` into a file git ignores, and the console only reads them to keep them out of what it shows.

## Worth knowing

- The first start of the local test database downloads its Docker images, which takes several minutes. Later starts take about a minute and a half.
- Port 8090 (the test copy) and the ports of the local test database must be free.
- The test data is filled anew before every run, so a test never sees what an earlier run saved.
- `e2e/seed.spec.ts` is where Playwright's agents start: a signed-in sales rep on the local test database. It is also listed and run as a test.
- While the planner, the generator or the healer works, it uses the test copy and the test data as the last run left them; it cannot fill the data anew itself. The console does that before each of its own runs.
- If the type check, lint, build or unit tests take longer than 20 to 30 minutes each, the check counts them as failed.

## For developers

```
src/core/      what the console knows and does without a window: tests, pages, git, records, the gate, Playwright, the local stack, the agents, Claude Code
src/main/      the main process: the check, the fix and repair, the controller, the checked requests from the window
src/preload/   the only bridge between window and main process
src/renderer/  the window: it shows the state it is sent and sends back what you pressed
src/shared/    the contract between the two
test/          the tests, with stand-ins for Playwright, Docker, the agents and Claude Code; git is real
```

| Command (in `qa-console`) | What it does |
| --- | --- |
| `npm test` | All tests. Nothing outside throwaway folders is touched and Claude Code is never started. |
| `npm run typecheck` | Type check. |
| `npm run smoke` | Opens the built console on the real project, visits every screen and saves pictures to `smoke-output/`. Starts no check. |
| `npm run smoke:push` | Presses the final Approve in the real window, on a throwaway repository with a throwaway "server". |
| `npm run dist:win` | Builds the Windows installer into `release/`. |

Playwright's agents are started through Claude Code with Playwright's own definitions (`npx playwright init-agents --loop claude`, written into the console's folder, not the project) and Playwright's own test tools (`npx playwright run-test-mcp-server`). They get no tool that runs a command.

`QAC_DATA_DIR` sets another folder for the record and the settings; `QAC_PROJECT` another project folder.
