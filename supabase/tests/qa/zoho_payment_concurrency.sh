#!/usr/bin/env bash
# =====================================================================
# Zoho Payments (Sandbox): payment attempts started AT THE SAME MOMENT (two
# tabs, a double tap, a webhook beside a check) can never take one order or
# one cart above what is owed. Needs separate connections, so it is not one
# of tests/*.sql: run it against the throwaway database that run.sh leaves
# running with QA_KEEP=1. Never against a real database: it writes rows.
#
#   QA_KEEP=1 PG_BIN=... bash supabase/tests/qa/run.sh tests/60_zoho_payment_balance.sql
#   PG_BIN=... bash supabase/tests/qa/zoho_payment_concurrency.sh
# =====================================================================
set -euo pipefail
PG_BIN="${PG_BIN:-}"; PORT="${QA_TEST_PORT:-54331}"
PSQL=("${PG_BIN:+$PG_BIN/}psql" -X -q -A -t -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$PORT" -U postgres -d qa_test)
RUN="conc$(date +%s)"

IDS="$("${PSQL[@]}" <<SQL
WITH u AS (INSERT INTO auth.users (id, email) VALUES (gen_random_uuid(), '$RUN@example.invalid') RETURNING id),
     p AS (INSERT INTO public.profiles (id, username, full_name) SELECT id, '$RUN', 'QA Concurrency' FROM u RETURNING id),
     r AS (INSERT INTO public.retailers (user_id, beat_id, name, address) SELECT id, 'qa-beat', 'QA $RUN', 'Test street' FROM p RETURNING id, user_id),
     o AS (INSERT INTO public.orders (idempotency_key, user_id, retailer_id, retailer_name, subtotal, total_amount, status, order_source)
           SELECT '$RUN', user_id, id, 'QA $RUN', 3000, 3000, 'confirmed', 'portal_order' FROM r RETURNING id, retailer_id)
SELECT retailer_id || ' ' || id FROM o;
SQL
)"
RETAILER="${IDS%% *}"; ORDER="${IDS##* }"

attempt() { # $1 = order id or NULL, $2 = cart hash, $3 = amount
  "${PSQL[@]}" -c "INSERT INTO public.zoho_payment_attempts (retailer_id, order_id, reference_number, status, amount, cart_hash, totals, payments_session_id, session_expires_at)
    VALUES ('$RETAILER', $1, 'QAT-' || replace(gen_random_uuid()::text, '-', ''), 'pending', $3, '$2', '{\"total\": 3000}', 'sess-' || gen_random_uuid(), now() + interval '15 minutes')" >/dev/null 2>&1 || true
}
held() { "${PSQL[@]}" -c "SELECT coalesce(sum(amount), 0)::text || ' in ' || count(*) FROM public.zoho_payment_attempts WHERE retailer_id = '$RETAILER' AND $1 AND status IN ('created', 'pending', 'succeeded')"; }
fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1: $2"; else echo "FAIL $1: got '$2', expected '$3'"; fail=1; fi; }

# 1. Twenty requests for 2,000 at once on a 3,000 cart: exactly one is opened.
for _ in $(seq 20); do attempt NULL "$RUN-cart" 2000 & done; wait
check "20 x 2,000 at once on a 3,000 cart" "$(held "cart_hash = '$RUN-cart'")" "2000.00 in 1"

# 2. Twenty requests for 1,000 at once on the same cart: one more fits, never two.
for _ in $(seq 20); do attempt NULL "$RUN-cart" 1000 & done; wait
check "20 x 1,000 at once on the rest of that cart" "$(held "cart_hash = '$RUN-cart'")" "3000.00 in 2"

# 3. Twenty requests for 2,000 at once on a 3,000 order: exactly one is opened.
for _ in $(seq 20); do attempt "'$ORDER'" "order:$ORDER" 2000 & done; wait
check "20 x 2,000 at once on a 3,000 order" "$(held "order_id = '$ORDER'")" "2000.00 in 1"

# 4. That payment is confirmed ten times at once (repeated webhooks and checks)
#    while ten new requests for 2,000 arrive: 2,000 paid once, nothing new opened.
for _ in $(seq 10); do
  "${PSQL[@]}" -c "UPDATE public.zoho_payment_attempts SET status = 'succeeded', verified_at = now() WHERE order_id = '$ORDER' AND status <> 'succeeded'" >/dev/null 2>&1 &
  attempt "'$ORDER'" "order:$ORDER" 2000 &
done; wait
check "10 confirmations beside 10 new 2,000 requests" "$(held "order_id = '$ORDER'")" "2000.00 in 1"
check "paid after the repeated confirmations" "$("${PSQL[@]}" -c "SELECT coalesce(sum(amount), 0) FROM public.zoho_payment_attempts WHERE order_id = '$ORDER' AND status = 'succeeded'")" "2000.00"

# 5. Twenty requests at once for the remaining 1,000: one, and the order is covered exactly.
for _ in $(seq 20); do attempt "'$ORDER'" "order:$ORDER" 1000 & done; wait
check "20 x 1,000 at once on the remaining 1,000" "$(held "order_id = '$ORDER'")" "3000.00 in 2"

# 6. Refunds at the same moment (two administrators, a request beside Zoho's
#    notification) can never take the refunds of a payment above the payment.
PAID="$("${PSQL[@]}" -c "UPDATE public.zoho_payment_attempts SET payment_id = 'pay-$RUN' WHERE id = (SELECT id FROM public.zoho_payment_attempts WHERE order_id = '$ORDER' AND status = 'succeeded' AND amount = 2000 LIMIT 1) RETURNING id" | head -n 1)"
refund() { # $1 = amount, $2 = status
  "${PSQL[@]}" -c "INSERT INTO public.zoho_payment_refunds (attempt_id, retailer_id, payment_id, reference_number, request_key, status, amount)
    VALUES ('$PAID', '$RETAILER', 'pay-$RUN', 'QAR-' || replace(gen_random_uuid()::text, '-', ''), gen_random_uuid()::text, '$2', $1)" >/dev/null 2>&1 || true
}
refunds() { "${PSQL[@]}" -c "SELECT coalesce(sum(amount), 0)::text || ' in ' || count(*) FROM public.zoho_payment_refunds WHERE attempt_id = '$PAID' AND status IN ('requested', 'pending', 'succeeded')"; }
for _ in $(seq 20); do refund 1500 succeeded & done; wait
check "20 refunds of 1,500 at once on a 2,000 payment" "$(refunds)" "1500.00 in 1"
# Twenty requests for 300 at once: one waits for Zoho, never two.
for _ in $(seq 20); do refund 300 requested & done; wait
check "20 refund requests of 300 at once" "$(refunds)" "1800.00 in 2"
# 200 is left: twenty refunds of 500 are all refused, of twenty of 200 one fits.
for _ in $(seq 20); do refund 500 succeeded & done; wait
check "20 refunds of 500 with 200 left" "$(refunds)" "1800.00 in 2"
for _ in $(seq 20); do refund 200 succeeded & done; wait
check "20 refunds of 200 at once on the last 200" "$(refunds)" "2000.00 in 3"

# Refunds are history and cannot be deleted, so their payment stays in this throwaway database.
"${PSQL[@]}" -c "DELETE FROM public.zoho_payment_attempts a WHERE a.retailer_id = '$RETAILER' AND NOT EXISTS (SELECT 1 FROM public.zoho_payment_refunds r WHERE r.attempt_id = a.id)" >/dev/null
[ "$fail" -eq 0 ] && echo "== simultaneous payments can never exceed what is owed, simultaneous refunds never the payment"
exit "$fail"
