# QuickApp: what to test in the read-only test session

This is the product description the browser tests in this folder are generated
from. It says what the screens do, and what counts as a correct result in a
session in which nothing can be saved.

## The product

QuickApp is a web app for the field sales teams of consumer goods companies. A
sales representative keeps a list of retailers (shops), groups them into beats
(a beat is a route of retailers that are visited on the same day), takes orders
from a retailer and records the payments a retailer makes. Administrators manage
the master data and the connections to other systems; one of them is the Tally
Connector. The app is a single-page app. For a test run it is served at
http://localhost:8080.

## The build under test: a read-only test session

The app is connected to a backend with real records. This build therefore holds
back, in the browser, every request that would change anything. Reading works as
usual.

- Every page shows a small label in the bottom left corner with the text
  "Read-only test session: nothing is saved". It is a button with the element
  id `read-only-session-banner`, the last element of the page body (outside
  `#root`). A click on it goes to whatever lies under it.
- The same state is in the page title, which starts with "[Read-only test]" on
  every page, and on the `html` element as `data-read-only-session="active"`.
- When the app tries to save, the request is not sent and the label counts it:
  "Read-only test session: nothing is saved (held back: 1)", then 2, 3 and so
  on. A second counter, "could not be read: N", can stand beside it.
- The screen then shows its own message that the save did not work. The wording
  depends on the screen: some show "Read-only test session: not saved (...)",
  some a fixed text such as "Could not save retailer" or "Failed to create
  beat", and some keep the entry on the device and say it was saved offline.
- The page keeps a list of what was held back in
  `window.__readOnlySession.heldBack`. Each entry has `area` (for example
  "table" or "database function"), `what` (for example "add to retailers"),
  `method` and `path` (for example "/rest/v1/retailers"). The number of entries
  is `window.__readOnlySession.heldBackCount`.
- If the label ever reads "Read-only guard bypassed. Stop this test session.",
  the test has failed and must stop at once.

## Rules for every test

1. Open http://localhost:8080 and check BEFORE typing the sign-in that this is
   the read-only build: the page title starts with "[Read-only test]" and the
   button `#read-only-session-banner` with the text "Read-only test session"
   is on the page. If neither is there, stop and fail the test without signing
   in.
2. Never expect a record to be created, changed or deleted. A new retailer,
   order, payment or beat never appears in a list, and a success message such as
   "Retailer Created" or "Order Placed Successfully" is not the expected result.
3. A step that saves is correct when the form accepted the input, the save
   button was pressed, the number after "held back:" in the label is higher than
   it was just before the button was pressed, and the page still works. Where it
   is possible, also check that `window.__readOnlySession.heldBack` has a new
   entry for the record that was being saved.
4. Stay on http://localhost:8080. Never open another website and never follow a
   link that leads to another address (for example quickapp.ai).
5. Sign in only on the app's own sign-in page, with the test account. Never use
   "Forgot your password?", and never change the password, the e-mail address or
   the profile of the account.
6. The browser may have no location and no camera. Where a form demands a GPS
   location or a photo that the browser cannot give, the form's own message
   about the missing field is the correct result.
7. Do not repeat a wrong sign-in more than once in a test: the backend limits
   the number of sign-ins from one network.

## 1. Sign-in (`/auth`)

- A page that needs a sign-in sends a visitor who is not signed in to `/auth`.
- The page shows "Welcome", "Sign in to your account", the fields "Email
  Address" (placeholder "Enter your email") and "Password" (placeholder "Enter
  your password"), the button "Sign In as User" and the links "Admin Sign In"
  and "Forgot your password?".
- An e-mail address that is not valid shows "Please enter a valid email
  address". A password shorter than 6 characters shows "Password must be at
  least 6 characters".
- A wrong password shows an error message and the visitor stays on `/auth`. The
  message is a short pop-up at the edge of the page (for example "Invalid login
  credentials") that disappears after a few seconds.
- The right e-mail address and password show "Signed in successfully!" and open
  the dashboard at `/dashboard`.
- "Admin Sign In" changes the form: heading "Admin Sign In", button "Sign In as
  Admin", link "Back to user login". The test account is not an administrator,
  so a sign-in through this form must not open the app.

## 2. Add a retailer (`/add-retailer`)

- Reached from the dashboard through "Quick Add" and then "Add Retailer", or by
  opening `/add-retailer`.
- The form asks for "Retailer Name", a phone number, "Address", a beat, the
  retailer type, a category and a GPS location (button "Get Location"). Where
  the browser has no GPS, the fields "Latitude" and "Longitude" under that
  button take the coordinates typed by hand (for example 12.9716 and 77.5946).
  The save button reads "Save" (`data-testid="save-retailer-button"`).
- Pressing "Save" while required fields are empty shows "Missing Required
  Fields" and names them. Nothing is sent.
- With every required field filled, pressing "Save" tries to create the
  retailer. In this build it never reaches the backend, in one of two ways. On a
  normal connection the request is held back: the label counts it and the form
  shows that the retailer could not be saved. On a slow connection the app does
  not send at all: it keeps the retailer on the device and says "Retailer Saved
  Offline"; what it tries to send later is held back too. "Retailer Created"
  must never appear.

## 3. Create an order (`/order-entry`, `/cart`)

- An order is taken for one retailer. It is reached from a retailer in "My
  Retailers" (`/my-retailers`) or from a visit in today's visits
  (`/visits/retailers`); the address is
  `/order-entry?retailerId=<id>&retailer=<name>`.
- Where the organisation demands attendance first, the page shows the card
  "Attendance Required" with the button "Mark Attendance" in place of the
  products. Attendance cannot be marked in this build, so there the test ends,
  and it is correct when that card is shown.
- Otherwise the page lists products. A quantity is entered on a product and it
  is added; the app says "Added to Cart". The cart icon opens `/cart`.
- In the cart a payment type is chosen and the order is placed with the button
  at the bottom (its text depends on the setup, for example "Submit Order").
  With an empty cart, or with no payment type chosen, the cart says what is
  missing and sends nothing.
- Placing the order is held back in this build: the label counts it and no order
  is created.
- If the account has no retailer, the test is correct when "My Retailers" opens
  and shows that there are none.

## 4. Collect a payment

- A payment is recorded for a retailer that owes money: with the "Pay" button on
  a visit that has an amount due, or from the page "All Pending Payments"
  (`/pending-payments-all`).
- It opens the window "Mark Payment Received", which shows "Current Pending
  Amount", the payment methods Cash, Cheque, UPI and NEFT, and the buttons
  "Received Full Payment", "Mark Partial Payment" and "Cancel".
- For a part payment an amount is typed. While the amount is empty, "Mark
  Partial Payment" cannot be pressed. Zero gives the short pop-up message
  "Please enter a valid amount". An amount above the amount due gives "Payment amount cannot
  exceed pending amount". Nothing is sent in either case.
- With Cash chosen, "Received Full Payment" tries to record the payment. In this
  build it is held back: the label counts it, the window says the payment could
  not be recorded, and the amount due is unchanged after the page is loaded
  again.
- If no retailer owes money, the test is correct when "All Pending Payments"
  opens and shows "No pending payments found".

## 5. Create a beat (`/my-beats`)

- "My Beats" lists the beats of the signed-in user. The button "Create New Beat"
  opens the form; `/my-beats?openCreateModal=true` opens it directly.
- The form asks for a beat name and lets the user tick the retailers of the
  beat. Its button reads "Create Beat (N retailers)" and cannot be pressed while
  the name is empty.
- With a name typed, pressing the button tries to create the beat. In this build
  it is held back: the label counts it, the app says the beat could not be
  created, and the beat is not in "My Beats" afterwards.

## 6. Tally Connector (`/admin/connectors`)

- The page is for system administrators only. The test account is not one, so
  the controls of the page (the card "Local TallyPrime connection", pairing,
  sync commands) must never be shown to it. What it gets depends on its profile:
  with no admin permission at all, `/admin/connectors` leads to `/dashboard`;
  with some other admin permission, the page shows only the message "System
  administrator access required".
- Without a sign-in, `/admin/connectors` leads to `/auth`.

## Not part of these tests

The distributor portal, the customer portal, the public website pages, anything
that needs a camera, a file to upload, a text message, an e-mail or a second
person, and the Windows program of the Tally Connector.
