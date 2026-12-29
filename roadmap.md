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
- [x] Read-only inspection, plan and Sandbox isolation approved (23 Dec 2026)
- [x] Three new payment tables, four functions deployed, Pay Now beside Place Order, payment history, admin page for test retailers, tests
- [ ] Sandbox credentials as Edge Function secrets — waits for the user (six names, see `supabase/functions/_shared/zoho-payments/AGENTS.md`)
- [ ] Webhook registered in the Zoho Sandbox portal — waits for the user
- [x] Pay Now opened to every retailer; the test list no longer decides (23 Dec 2026)
- [ ] One real Zoho Sandbox transaction tested with the user (success, failure, closed window, webhook)

## Payment checkout presentation
- [x] Remove the highlighted Zoho Payments card from Admin Controls without removing the protected page
- [x] Put one Pay Now button beside payment selection, requiring a chosen method
- [x] Check the selection-first checkout on desktop and mobile with invented data; 12 frontend tests and 9 Sandbox rule tests passed (no actual payment)

## Approved payment fixes (23 Dec 2026)
- [x] Add only the service-role read permission for the existing retailer price calculation
- [x] Require a verified payment for the current cart before Place Order; show “Pay first” otherwise
- [x] Check the pay-first block and Sandbox payment tests without creating business records

## Pay Now on orders in My Orders (24 Dec 2026)
- [x] Link a test payment to its order in the payment table only (`order_id`, one open attempt per order)
- [x] New function for an order's outstanding amount; payment list by order; both deployed
- [x] Pay Now and the payment result on pending order cards; none on paid, cancelled or test-paid orders
- [x] Checked: refusals on the live server, Zoho's Sandbox window opening for a real ₹380 order session (closed without paying), result shown on the right order, no business write
- [ ] A test payment completed by the user from My Orders

## Payment Mode and Payment Method across the Retailer Portal (requested 24 Dec 2026)
- [x] Existing payment flows inspected (sales team's cart, retailer cart, My Orders, order page, home)
- [x] Reference screenshot received: three equal-width mode buttons, pale-blue selected state, four radio methods in one row
- [x] Cash, cheque and NEFT: choice only, noted on the order; staff collects and records money through the existing workflow
- [x] Full Credit places the order unpaid; Full and Partial Payment still pay first for UPI
- [x] Build the shared mode/method interface in the catalogue, cart and My Orders, including partial amounts and Full Credit
- [x] Support server-priced partial Sandbox payments for the cart and an order's outstanding balance
- [x] Tested with a stubbed checkout and captured requests: UPI full/partial, choice-only Cash, Full Credit unpaid orders, remaining-balance validation, order payloads and My Orders without opening the order; no live business writes
- [x] Deployed `zoho-payment-create-session` and `zoho-payment-order-session` with server-side partial-amount checks
- [x] Payments for one order or one cart can never add up to more than is owed (server balance check, database safeguard, tests incl. simultaneous attempts)
- [x] My Orders and the order page show paid amount, balance and Paid from the test payments (display only; the order is not written)
- [x] Decision confirmed (24 Dec): keep the Place Order tap after a verified Sandbox payment; no automatic order placement
- [ ] A real Sandbox run by the user: part payment, a refused over-payment, then the rest, from My Orders
- [x] Partial Payment amount starts empty (`Enter amount`), is never remembered; remaining balance in Cart and My Orders follows the server after each confirmed payment (24 Dec)

## Refunds of test payments (requested 24 Dec 2026)
- [x] Refund history table and database safeguards (never above the payment, one waiting refund, history kept)
- [x] Function `zoho-payment-refund` for system administrators; refund notifications handled by the webhook; all six payment functions deployed
- [x] Refunded amounts no longer count as paid (server balance, database safeguard, retailer portal display)
- [x] Refund action and refund history in the payment list of the Zoho Payments (Sandbox) page
- [x] Automated tests with a stand-in Zoho and a throwaway database (full, partial, several, too much, duplicates, pending, failed, late and unsigned notifications)
- [ ] Refresh token with the refund scopes (`ZohoPay.refunds.CREATE`, `ZohoPay.refunds.READ`) — waits for the user
- [ ] `refund.succeeded` and `refund.failed` switched on for the webhook in Zoho's Sandbox — waits for the user
- [ ] One real Sandbox refund — only with the user's explicit approval
