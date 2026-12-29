# TestSprite test report: QuickApp

## 1️⃣ Document Metadata

- **Project:** quick-app-remixx (QuickApp web app)
- **Date of the runs:** 21 and 22 December 2026
- **Tested build:** the read-only test session, built with `npm run build:readonly` and served with `npm run preview:readonly` on port 8080. Every write is held back in the browser (`src/lib/readOnlySession/`), so no run saved anything.
- **Account:** an ordinary test user made for these tests (no administrator permissions). Its sign-in is never in these files: the tests read `QA_TEST_EMAIL` and `QA_TEST_PASSWORD`, and the address from `QA_BASE_URL`.
- **How the tests ran:** TestSprite MCP, `serverMode: production`, three tests at a time, with the rules in the run instruction (confirm the read-only marks before typing, sign in once, stay on the app, never write customer names into a result).
- **Plan:** `testsprite_frontend_test_plan.json` (26 tests), written from `quickapp-test-brief.md`.

## 2️⃣ Requirement Validation Summary

Status is the latest run of each test. "Blocked" means TestSprite stopped because the account lacks a record the test needs; nothing in the app was found wrong.

### Sign-in

| Test | Status | Notes |
|---|---|---|
| TC001 Sign in and reach the dashboard | ✅ Passed | |
| TC003 Signed-out visitor sent away from a protected page | ✅ Passed | |
| TC020 Wrong password keeps you on sign-in | ✅ Passed | Failed twice before: the error is a pop-up that disappears after four seconds, and TestSprite read the page too late. The run instruction now tells it to read at once. The app was checked by hand too. |
| TC023 Invalid e-mail format refused | ✅ Passed | |
| TC025 Short password refused | ✅ Passed | |

### Add a retailer

| Test | Status | Notes |
|---|---|---|
| TC016 Required fields block the save | ✅ Passed | |
| TC006 Save with valid details is held back | ⛔ Blocked | The form needs a beat, and the test account has none. The test was corrected twice before: coordinates are typed (the test browser has no GPS), and on a slow connection the app keeps the retailer on the device ("Retailer Saved Offline") instead of sending it. |

### Create an order

| Test | Status | Notes |
|---|---|---|
| TC019 Empty cart cannot be ordered | ✅ Passed | |
| TC007 Order from My Retailers, placed from the cart | ⛔ Blocked | My Retailers shows no retailer for the test account. |
| TC013 Payment type required before placing an order | ⛔ Blocked | Order entry first asks for today's attendance, which cannot be saved in a read-only session; the cart stays empty. |
| TC014 Attendance-required state on visit order entry | ⛔ Blocked | The account has no visit today. |

### Collect a payment

| Test | Status | Notes |
|---|---|---|
| TC008 Record a full payment | ✅ Passed | Held back. |
| TC009 Pending payments list | ✅ Passed | |
| TC010 Payment from the pending payments list | ✅ Passed | Held back. |
| TC015 Partial payment above the amount due is refused | ✅ Passed | |
| TC017 Payment details required | ✅ Passed | |
| TC018 Partial payment amount checked | ✅ Passed | The expectation was corrected: with an empty amount the button cannot be pressed; 0 gives "Please enter a valid amount". |
| TC024 Close the payment window | ✅ Passed | |
| TC022 Empty state without pending payments | ❌ Failed | The test assumes an account with no pending payments; the test account has some. It needs an account without any, or a test backend. |
| TC026 Empty pending payments state | ❌ Failed | Same as TC022 (duplicate). |

### Create a beat

| Test | Status | Notes |
|---|---|---|
| TC021 Beat name required | ✅ Passed | |
| TC012 Create a beat from My Beats | ❌ Failed | The app did the right thing: the save was held back and the page said "Failed to create beat". TestSprite could not read the counter on the read-only label (a control of its own, outside the page's main content). The generated file was corrected by hand to read the label itself, and the plan's steps now say where the counter is; this has not been seen passing yet. |
| TC011 Create a beat with selected retailers | ⛔ Blocked | No retailers to select (seen with an earlier test account; the current one has none either). |

### Tally Connector page

| Test | Status | Notes |
|---|---|---|
| TC005 Signed-out visitor sent away | ✅ Passed | |
| TC002 Page closed to people who are not system administrators | ❌ Failed | The test account is shown the connector controls. The page was fixed during these runs: it now asks the database (`is_system_admin`) before it shows a control (`src/pages/admin/TallyConnector.access.test.tsx`). The answer for this account has to be checked before the test can pass. |
| TC004 Same check (duplicate of TC002) | ❌ Failed | Same cause. Its group in the plan ("Create a beat") is wrong. |

## 3️⃣ Coverage & Matching Metrics

- **26 tests:** 16 passed, 5 failed, 5 blocked.

| Area | Tests | Passed | Failed | Blocked |
|---|---|---|---|---|
| Sign-in | 5 | 5 | 0 | 0 |
| Add a retailer | 2 | 1 | 0 | 1 |
| Create an order | 4 | 1 | 0 | 3 |
| Collect a payment | 9 | 7 | 2 | 0 |
| Create a beat | 3 | 1 | 1 | 1 |
| Tally Connector page | 3 | 1 | 2 | 0 |

**Covered:** signing in and its error messages; protected pages and the connector page closed to signed-out visitors; the retailer form's required fields; the empty cart; the pending payments list and every check of the payment window, including full and partial payments that are held back; the beat name check.

**Not covered yet:** saving a retailer, placing an order, creating a beat with retailers, visit and attendance flows (all need records the test account does not have); the connector page for a person who is not a system administrator; the empty state of pending payments; anything after a save, because a read-only session saves nothing.

## 4️⃣ Key Gaps / Risks

- **The test account has no beat, no retailer in My Retailers and no visit.** Giving it some means real records in the live database, and new retailers and orders are sent to TallyPrime by database triggers. A separate test backend would let save flows be tested end to end.
- **Connector page for non-administrators (TC002, TC004):** the page now checks `is_system_admin`; the account's own answer still has to be looked at.
- **TestSprite's AI** misses short pop-up messages unless told to read at once, and does not list what lies outside an open window; the plan's steps say so where it matters. With seven tests at once the app's lists did not finish loading, so tests run three at a time.
- **Duplicates in the plan:** TC002/TC004, TC008/TC010, TC011/TC012, TC022/TC026.
- **Generated files:** TestSprite writes the sign-in into every file. `npm run scrub:tests` replaces it after every run, and `npm run scrub:tests -- --check` tells whether the files are clean. It does not know customer names: one generated step named a retailer and was changed by hand to pick the first row.
