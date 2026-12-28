# QuickApp QA Console

A Windows desktop program that runs on your PC only. It shows TestSprite's test cases and results in plain words, runs a check before development code goes to the main branch, lets you decide what happens with each failure, and keeps a permanent record of everything.

Nothing from it goes into the web app, the database or the deployed site. It uses no GitHub Actions, no GitHub issues and no cloud service of its own.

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

1. **Settings screen.** Check the project folder and the main branch. The main branch is the one approved code is pushed to; it starts as `tally_connector`. The development branch is whatever branch the project folder is on. Choose a backup folder for the daily copy of the record.
2. **TestSprite.** The console uses the TestSprite connection Claude Code already has for this folder. On the Check screen, press **Set up TestSprite**. TestSprite's own page opens in the browser: choose the frontend, port 8080, and enter the test sign-in there. The console never asks for the sign-in and never stores it.
3. **Claude Code.** Open a terminal and run `claude auth login` once. Claude Code is needed for Approve and for writing cases for a new feature.
4. **Port 8080** must be free. The console builds and serves the read-only copy of the app there itself, and stops it afterwards.
5. **Git's sign-in to GitHub.** The final Approve pushes with git as it is set up on this PC. If git has no saved sign-in for GitHub yet, Git's own sign-in window appears at the first push; the console never sees that sign-in. To have it saved beforehand, push any branch once from a terminal.

## The window

The side bar on the left lists the sections. Under them it shows the two branches and how many commits wait for the main branch, whether TestSprite and Claude Code are ready, and the **Look again** button, which asks the server and reads the project folder again.

| Section | What it is for |
| --- | --- |
| Cases | One list of every test case: its title, area, latest result and your decision, with Approve, Decline and Ignore at the end of the row of a case that failed or could not run. The counts at the top are also filters, next to a search box and the choices for area, result and decision. Selecting a row opens its details beside the list: what it checks, its steps, what it expects, what it touches (area, pages, files), the latest result, the files a fix would most likely change, and the decision with a note. |
| Check | The **Run check** button and the five steps of a check as they happen. |
| Fix | The fix that is open, if any: what changed, before and after, and the new results. |
| Final Approve | What still stands in the way of the push, and the push itself. |
| Records | Everything that happened, with search, export and the daily copy. |
| Settings | Project folder, branches, backup folder. |

## A check

The console tells you when the development branch has commits the main branch does not have and they have not been checked. A check starts only when you press **Run check**. It runs in this order:

1. **Free checks**: type check, lint, build and unit tests. If one fails, the check shows it and asks whether to continue. No TestSprite credit is spent before your answer.
2. **Read-only copy**: the console builds the read-only copy of the development code, serves it on this PC and confirms it with `npm run check:readonly`. If it cannot be confirmed, the check ends and TestSprite is not started.
3. **Existing cases**: the console shows how many cases wait and how many credits are left, and asks. You can untick areas. Cases run three at a time. Ignored cases are left out.
4. **New feature**: the console asks what the new feature should do. From your description and from what changed since the main branch, TestSprite writes the cases. The console then asks whether to run them.
5. **Affected pages**: the pages the change reaches, worked out from the code, with the cases that cover each.

**Stop** ends a check where it is. Results recorded up to then are kept.

## Deciding on a failure

Every case that failed or could not run has three buttons:

- **Approve**: this one failure is sent to Claude Code, which changes the app. Nothing is kept until you accept it.
- **Decline**: nothing is changed now. The case is shown again in the next check.
- **Ignore**: accepted as it is. The case is not run and not raised again until you press **Un-ignore**.

Decline and Ignore can be given to several cases at once: tick their rows (or the box in the heading for every case shown that still asks for a decision), type one note if you like, and press **Decline N** or **Ignore N**. The console asks once more before it records them. Approve is never given to several cases: a fix is always for one failure, one at a time.

## Which files a fix would change

Before you approve, every case that failed or could not run lists the **files a fix would most likely change**: the file of each page the case covers, and the parts of that page that at most four pages use. The console reads this from the app's own code (the pages in `src/App.tsx` and the import statements); nothing is run for it. The list holds only files a fix is allowed to change.

It is where the cause most likely is, not a promise. Claude Code gets the same list as a place to start reading and decides the exact files while it works. The files it really changed are named on the Fix screen and under the case as soon as it has changed them, and an accepted fix keeps its file names under the case and in the record.

## A fix

A fix starts only by your Approve, for that one case. There are no automatic fixes.

1. Claude Code reads the failure and changes the app. It gets no tool for running commands.
2. The console looks at every file that differs afterwards. A fix may change app code only: files under `src/`, `index.html` and `public/`. If it touched a test, `supabase/`, `tally-agent/`, a settings file, an `.env` file, the read-only guard or anything else, the console puts everything back and says so.
3. The type check runs. If it fails, nothing is sent to TestSprite.
4. The read-only copy is built with the change and confirmed, and the failed case runs again, together with the cases for the pages the change reaches. If that is more than three cases, the console asks first.
5. The Fix screen shows each changed file before and after, what Claude Code said, and the new results. You choose:
   - **Accept**: one commit named `Fix TC012: <title of the case>`, holding exactly the changed files.
   - **Try again**: Claude Code gets what happened and your note. At most 5 tries per failure.
   - **Discard**: every changed file is put back.

To undo one accepted fix later, revert its commit: `git revert <commit>`. The commit is listed on the case and in the record.

A fix needs the project folder without uncommitted app changes, so that its commit holds only the fix. If the console is closed while a fix is open, it takes the fix up again at the next start, untested.

## The final Approve

The push to the main branch unlocks only when all of this is true:

- One check ran to its end on exactly the commit that would be pushed. A fix makes a new commit, so this check is always after the last fix.
- That check ran every case that is not ignored.
- Every one of those cases passed, or failed and was declined by you. A failure you have not decided on blocks the push.
- No app file is changed without a commit, no fix is open, and the main branch has no commit the development branch lacks.

Pressing **Approve: push to …** pushes nothing yet. The console asks the server again and shows exactly what would go: the commits, the files, and what the push sets off (GitHub workflows in the code, Lovable's deployment of `supabase/functions`, database files). Declined cases are listed in a warning with a tick box you must tick. Only the button in that window pushes.

The push is a plain push of the checked commit. The console never forces a push and never overwrites the main branch. If the main branch moved on the server in the meantime, nothing is pushed.

## The record

Every check, case result, decision, fix, discard and push is one line in `records.jsonl` in the folder `QuickApp QA Console` in your user folder. Lines are only added, never changed or removed. The console works out what it remembers (ignored cases, earlier fixes, the last full check) from this file each time it starts.

- **Search** on the Records screen: by words, by case, by kind.
- **Export**: the whole record or what fits the search, as a spreadsheet file (CSV) or JSON.
- **Daily copy**: once a day into the backup folder you chose, one file per day. Earlier days are never written over.

No key, token or password is written to the record. What other programs print passes through a filter first, and fields named like a credential are dropped.

## TestSprite credits

- Nothing that costs credits starts without a question, and the question shows the credits left.
- Cases run three at a time.
- Each check and each fix ends with the credits it used.

## What the console never does

- Fix anything by itself, or change, add or delete a test.
- Write a test case. New cases are written by TestSprite; the console adds them to the plan as they are and gives each the next free number, because TestSprite numbers every plan from TC001.
- Run TestSprite against anything but the confirmed read-only copy.
- Push without the full check, the preview and your confirmation, or with force.
- Work while the project folder is on the main branch.
- Store the TestSprite key or a sign-in. The key is read from Claude Code's settings when needed and kept in memory only.

## Worth knowing

- During a run TestSprite opens its own progress page in the browser. That is TestSprite, not the console.
- TestSprite writes files into `testsprite_tests/` during a run. The console runs `npm run scrub:tests` after every run, which takes the sign-in out of them. It does not commit them: read new files before you commit them, because the repository is public.
- A wrong test case is corrected through TestSprite, as before: correct the description in `testsprite_tests/quickapp-test-brief.md` and have TestSprite write the case again. The console has no button for this.
- Cases for a part of the app that already exists and did not change are also made through TestSprite directly. The console's "new feature" step writes cases only for what changed since the main branch.
- If the type check, lint, build or unit tests take longer than 20 to 30 minutes each, the check counts them as failed.

## For developers

```
src/core/      what the console knows and does without a window: cases, pages, git, records, the gate, TestSprite, Claude Code
src/main/      the main process: the check, the fix, the controller, the checked requests from the window
src/preload/   the only bridge between window and main process
src/renderer/  the window: it shows the state it is sent and sends back what you pressed
src/shared/    the contract between the two
test/          the tests, with stand-ins for TestSprite, Claude Code and the read-only build; git is real
```

| Command (in `qa-console`) | What it does |
| --- | --- |
| `npm test` | All tests. No credit can be spent and no real server is reached. |
| `npm run typecheck` | Type check. |
| `npm run smoke` | Opens the built console on the real project, visits every screen and saves pictures to `smoke-output/`. Starts no check. |
| `npm run smoke:push` | Presses the final Approve in the real window, on a throwaway repository with a throwaway "server". |
| `npm run dist:win` | Builds the Windows installer into `release/`. |

`QAC_DATA_DIR` sets another folder for the record and the settings; `QAC_PROJECT` another project folder.
