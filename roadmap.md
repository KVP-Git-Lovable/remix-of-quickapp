# Tally Connector

- [x] Add tenant-scoped Tally tables, admin-only RLS, and secure sync RPCs
- [x] Add and deploy enqueue, pairing, polling, and acknowledgement Edge Functions
- [x] Add the Tally Connector admin card, protected route, and four-tab page
- [x] Verify access rules, endpoint authentication, sync-rule tests, and preview build
- [ ] Signed-in pairing and manual queue run — blocked because automatic sign-in is unsupported and the existing admin password is rejected
- [ ] Windows agent (deferred by user)

# Address autocomplete (built in this project — user's answer)

- [x] Address search that fills address, PIN code, state and country; all stay editable
- [x] Retailer forms (add/edit page and quick add to beat): PIN code, state and country fields, saved
- [x] Distributor forms (add and edit): PIN code, state and country fields, saved (new optional columns `pincode`, `country`)
- [x] Search, auto-fill and manual edits checked on mobile and desktop sizes on a test page
- [ ] The same check inside the signed-in retailer and distributor forms — blocked: signed-in checks are not available for this project's backend; needs the user to try it
- [ ] Port to Production — waits for the user's approval after checking here; has to be requested inside the Production project

## Zoho Payments (Sandbox) in the retailer portal
- [x] Read-only inspection and plan presented (23 Dec 2026)
- [x] Sandbox isolation approved: test records only, no real order, invoice or Tally entry
- [ ] Waiting on the user: approval of the plan, confirmation the Zoho Sandbox account is ready, phone numbers of test retailers
- [ ] Build: new payment tables, four Edge Functions, secrets, Pay Now beside Place Order, payment history list, tests
- [ ] One real Zoho Sandbox transaction tested with the user
