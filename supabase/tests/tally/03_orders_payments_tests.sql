-- Orders and payments to Tally (20261215180000). Run by run_details_local.sh, in a throwaway database only. All data is invented.
\set ON_ERROR_STOP on
SET client_min_messages = notice;
\set alpha '''00000000-0000-0000-0000-000000000001'''
\set beta '''00000000-0000-0000-0000-000000000010'''
SET tally.mode = 'ok';

-- A connector with a TallyPrime behind it. Modes: ok, refuse, silent (takes jobs and never answers), away (does not poll).
CREATE TABLE pg_temp.book (n serial, kind text, voucher text, party text, amount numeric, d text, account text);
CREATE TABLE pg_temp.ledgers (name text PRIMARY KEY);
INSERT INTO pg_temp.ledgers VALUES ('Alpha'), ('Cash');
CREATE FUNCTION pg_temp.cycle() RETURNS int LANGUAGE plpgsql AS $$
DECLARE j record; n int := 0; v jsonb; a uuid := 'aaaaaaaa-0000-0000-0000-0000000000a1'; mode text := current_setting('tally.mode');
BEGIN
  UPDATE public.tally_voucher_outbox SET next_try_at = LEAST(next_try_at, now()) WHERE status = 'waiting';
  FOR j IN SELECT * FROM public.tally_claim_agent_jobs(a, 50) LOOP
    IF j.direction = 'TALLY_TO_APP' THEN
      SELECT jsonb_agg(jsonb_build_object('master_type', 'LEDGER', 'name', l.name, 'parent_group', CASE l.name WHEN 'Cash' THEN 'Cash-in-Hand' ELSE 'Sundry Debtors' END, 'tally_guid', 'g-' || l.name,
        'metadata', jsonb_build_object('address', NULL, 'pincode', NULL, 'outstanding_amount', (SELECT COALESCE(sum(b.amount), 0) FROM pg_temp.book b WHERE b.party = l.name)))) INTO v FROM pg_temp.ledgers l;
      PERFORM public.tally_ack_agent_job(a, j.id, 'synced', NULL, NULL, '{}', NULL, v);
      CONTINUE;
    END IF;
    n := n + (j.record_type <> 'LEDGER')::int; -- retailer details are counted in 02
    IF j.record_type = 'LEDGER' THEN
      UPDATE pg_temp.ledgers SET name = j.payload->>'name' WHERE name = j.payload->>'previous_name';
      UPDATE pg_temp.book SET party = j.payload->>'name' WHERE party = j.payload->>'previous_name';
      INSERT INTO pg_temp.ledgers VALUES (j.payload->>'name') ON CONFLICT DO NOTHING;
      PERFORM public.tally_ack_agent_job(a, j.id, 'synced', NULL, NULL, '{}', NULL, '[]');
    ELSIF mode = 'silent' THEN NULL;
    ELSIF mode = 'refuse' OR NOT EXISTS (SELECT 1 FROM pg_temp.ledgers l WHERE l.name = j.payload->>'party_ledger_name') THEN
      PERFORM public.tally_ack_agent_job(a, j.id, 'failed', NULL, NULL, '{}', 'Ledger does not exist', '[]');
    ELSE
      INSERT INTO pg_temp.book (kind, voucher, party, amount, d, account) VALUES (j.record_type, j.payload->>'voucher_number', j.payload->>'party_ledger_name',
        CASE j.record_type WHEN 'SALES_VOUCHER' THEN (j.payload->>'total_amount')::numeric ELSE -(j.payload->>'amount')::numeric END, j.payload->>'date', j.payload->>'cash_bank_ledger_name');
      PERFORM public.tally_ack_agent_job(a, j.id, 'synced', NULL, NULL, '{}', NULL, '[]');
    END IF;
  END LOOP;
  RETURN n;
END $$;
CREATE FUNCTION pg_temp.later(p interval) RETURNS void LANGUAGE sql AS $$
  UPDATE public.tally_voucher_outbox SET arrived_at = arrived_at - p WHERE status = 'waiting';
  UPDATE public.tally_sync_queue SET locked_at = locked_at - p WHERE status = 'processing' $$;
CREATE FUNCTION pg_temp.pull() RETURNS void LANGUAGE plpgsql AS $$ BEGIN
  DELETE FROM public.tally_sync_queue WHERE idempotency_key LIKE 'auto:%'; PERFORM pg_temp.cycle(); END $$;
CREATE FUNCTION pg_temp.ord(p_id text, p_retailer uuid, p_total numeric) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO public.orders (id, retailer_id, total_amount) VALUES ((p_id || '-0000-0000-0000-000000000000')::uuid, p_retailer, p_total) RETURNING id $$;
CREATE FUNCTION pg_temp.pay(p_id text, p_retailer uuid, p_amount numeric, p_method text) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO public.retailer_payment_collections (id, retailer_id, amount, payment_method) VALUES ((p_id || '-0000-0000-0000-000000000000')::uuid, p_retailer, p_amount, p_method) RETURNING id $$;
CREATE FUNCTION pg_temp.state(p_id text) RETURNS text LANGUAGE sql AS $$ SELECT status FROM public.tally_voucher_outbox WHERE left(record_id::text, 8) = p_id $$;
CREATE FUNCTION pg_temp.listed(p_voucher text, p_reason text) RETURNS boolean LANGUAGE sql AS $$
  SELECT EXISTS (SELECT 1 FROM public.tally_sync_review WHERE field = p_voucher AND reason = p_reason AND status = 'open') $$;
CREATE FUNCTION pg_temp.owes(p_name text) RETURNS numeric LANGUAGE sql AS $$ SELECT pending_amount FROM public.retailers WHERE name = p_name $$;
CREATE FUNCTION pg_temp.in_book(p_voucher text) RETURNS bigint LANGUAGE sql AS $$ SELECT count(*) FROM pg_temp.book WHERE voucher = p_voucher $$;

DO $$ BEGIN
  ASSERT (SELECT count(*) FROM public.tally_voucher_outbox) = 0 AND (SELECT count(*) FROM public.tally_sync_queue) = 1;
  PERFORM pg_temp.cycle(); PERFORM pg_temp.cycle();
  ASSERT (SELECT count(*) FROM pg_temp.book) = 0;
  RAISE NOTICE 'PASS  1 applying the file sends nothing, and records from before it stay where they are';
END $$;

-- 2 An order waits, then goes once.
SELECT pg_temp.ord('a1000000', :alpha, 100) \gset _
DO $$ BEGIN
  ASSERT pg_temp.cycle() = 0, 'a new order waits'; ASSERT pg_temp.state('a1000000') = 'waiting';
  ASSERT NOT pg_temp.listed('ORD-A1000000', 'voucher_waiting'), 'a normal wait is not reported';
  PERFORM pg_temp.pull();
  ASSERT pg_temp.owes('Alpha') = 100, 'the order is part of the balance while it waits';
  PERFORM pg_temp.later('16 minutes'); ASSERT pg_temp.cycle() = 1; ASSERT pg_temp.state('a1000000') = 'done';
  ASSERT (SELECT (kind, party, amount, d) = ('SALES_VOUCHER', 'Alpha', 100, CURRENT_DATE::text) FROM pg_temp.book);
  PERFORM pg_temp.pull(); ASSERT pg_temp.owes('Alpha') = 100, 'and is not counted twice afterwards';
  ASSERT pg_temp.cycle() = 0; ASSERT pg_temp.in_book('ORD-A1000000') = 1;
  ASSERT (SELECT payload @> '{"items": [], "taxes": [], "discount_amount": 0}' AND NOT payload ? 'party_details' AND idempotency_key = 'quickapp:order:a1000000-0000-0000-0000-000000000000' FROM public.tally_sync_queue WHERE external_id LIKE 'a1000000%');
  RAISE NOTICE 'PASS  2 an order waits 15 minutes, goes once, and the balance is right before and after';
END $$;

-- 3 A cash payment goes at once.
SELECT pg_temp.pay('b1000000', :alpha, 40, 'cash') \gset _
DO $$ BEGIN
  ASSERT pg_temp.cycle() = 1; ASSERT (SELECT (amount, account) = (-40, 'Cash') FROM pg_temp.book WHERE voucher = 'RCPT-B1000000');
  PERFORM pg_temp.pull(); ASSERT pg_temp.owes('Alpha') = 60; ASSERT pg_temp.cycle() = 0;
  RAISE NOTICE 'PASS  3 a cash payment goes at once, and once';
END $$;

-- 4 What multiplied the receipts in December: the same records queued again under other keys, and Tally's own receipts sent back.
INSERT INTO public.tally_sync_queue (tenant_id, source_product, direction, record_type, external_id, idempotency_key, payload)
SELECT 'aaaaaaaa-0000-0000-0000-000000000001', 'quickapp', 'APP_TO_TALLY', t, i, t || i || k, '{"party_ledger_name":"Alpha","amount":1,"total_amount":1}'
FROM (VALUES ('RECEIPT_VOUCHER', 'b1000000-0000-0000-0000-000000000000'), ('SALES_VOUCHER', 'a1000000-0000-0000-0000-000000000000'), ('RECEIPT_VOUCHER', '0b000000-0000-0000-0000-000000000000')) v (t, i), (VALUES (':boot_2'), (':boot_3')) w (k);
INSERT INTO public.retailer_payment_collections (id, retailer_id, amount, payment_method, notes) VALUES ('b2000000-0000-0000-0000-000000000000', :alpha, 40, 'TALLY', 'Tally receipt x-1');
SELECT pg_temp.pay('b3000000', :alpha, 40, 'carry_forward'), pg_temp.pay('b4000000', :alpha, 40, 'credit_note') \gset _
INSERT INTO public.tally_sync_queue (tenant_id, source_product, direction, record_type, external_id, idempotency_key, payload)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'quickapp', 'APP_TO_TALLY', 'RECEIPT_VOUCHER', 'b2000000-0000-0000-0000-000000000000', 'boot', '{}');
DO $$ BEGIN
  ASSERT pg_temp.cycle() = 0, 'none of it reaches the connector';
  ASSERT pg_temp.state('b2000000') || pg_temp.state('b3000000') || pg_temp.state('b4000000') = 'skippedskippedskipped';
  PERFORM pg_temp.pull(); ASSERT pg_temp.owes('Alpha') = 60;
  RAISE NOTICE 'PASS  4 a second job for the same record is dropped; Tally receipts, carry-forwards and credit notes are not sent';
END $$;

-- 5 Cancelled before and after.
SELECT pg_temp.ord('a2000000', :alpha, 10) \gset _
UPDATE public.orders SET status = 'cancelled' WHERE id::text LIKE 'a2000000%';
DO $$ BEGIN
  PERFORM pg_temp.later('1 hour'); ASSERT pg_temp.cycle() = 0; ASSERT pg_temp.state('a2000000') = 'skipped'; ASSERT NOT pg_temp.listed('ORD-A2000000', 'voucher_changed');
  PERFORM pg_temp.pull(); ASSERT pg_temp.owes('Alpha') = 60;
END $$;
SELECT pg_temp.ord('a3000000', :alpha, 10) \gset _
DO $$ BEGIN PERFORM pg_temp.later('1 hour'); ASSERT pg_temp.cycle() = 1; END $$;
UPDATE public.orders SET status = 'cancelled' WHERE id::text LIKE 'a3000000%';
DO $$ BEGIN
  ASSERT pg_temp.listed('ORD-A3000000', 'voucher_changed'); ASSERT pg_temp.cycle() = 0;
  RAISE NOTICE 'PASS  5 an order cancelled in time is not sent; one cancelled later is listed';
END $$;

-- 6 Edited before and after.
SELECT pg_temp.ord('a4000000', :alpha, 10), pg_temp.ord('a4100000', :alpha, 12) \gset _
UPDATE public.orders SET replaced_by_order_id = 'a4100000-0000-0000-0000-000000000000' WHERE id::text LIKE 'a4000000%';
UPDATE public.orders SET replaces_order_id = 'a4000000-0000-0000-0000-000000000000' WHERE id::text LIKE 'a4100000%';
DO $$ BEGIN PERFORM pg_temp.later('1 hour'); ASSERT pg_temp.cycle() = 1; ASSERT pg_temp.in_book('ORD-A4000000') = 0 AND pg_temp.in_book('ORD-A4100000') = 1; END $$;
-- Now edited twice, after it was sent.
SELECT pg_temp.ord('a4200000', :alpha, 14), pg_temp.ord('a4300000', :alpha, 16) \gset _
UPDATE public.orders SET replaced_by_order_id = 'a4200000-0000-0000-0000-000000000000' WHERE id::text LIKE 'a4100000%';
UPDATE public.orders SET replaces_order_id = 'a4100000-0000-0000-0000-000000000000' WHERE id::text LIKE 'a4200000%';
UPDATE public.orders SET status = 'cancelled' WHERE id::text LIKE 'a4100000%';
DO $$ BEGIN ASSERT (SELECT detail LIKE '%now 14 instead of 12%' FROM public.tally_sync_review WHERE field = 'ORD-A4100000' AND reason = 'voucher_changed'); END $$;
UPDATE public.orders SET replaced_by_order_id = 'a4300000-0000-0000-0000-000000000000' WHERE id::text LIKE 'a4200000%';
UPDATE public.orders SET replaces_order_id = 'a4200000-0000-0000-0000-000000000000' WHERE id::text LIKE 'a4300000%';
DO $$ BEGIN
  PERFORM pg_temp.later('1 hour'); ASSERT pg_temp.cycle() = 0, 'an edit of a sent order is not a second sale';
  ASSERT pg_temp.state('a4200000') = 'skipped' AND pg_temp.state('a4300000') = 'skipped';
  ASSERT (SELECT detail LIKE '%now 16%' FROM public.tally_sync_review WHERE field = 'ORD-A4100000' AND reason = 'voucher_changed');
  RAISE NOTICE 'PASS  6 only the last version of an order is sent; an edit after that is listed with the new total, never sent as a second sale';
END $$;

-- 7 Deliveries.
SELECT pg_temp.ord('a5000000', :alpha, 5), pg_temp.ord('a5100000', :alpha, 5) \gset _
UPDATE public.orders SET delivery_status = 'in_packing_list' WHERE left(id::text, 3) = 'a50' OR left(id::text, 3) = 'a51';
DO $$ BEGIN PERFORM pg_temp.later('2 days'); ASSERT pg_temp.cycle() = 0, 'not before it is delivered'; END $$;
UPDATE public.orders SET delivery_status = 'delivered' WHERE id::text LIKE 'a5000000%';
UPDATE public.orders SET delivery_status = 'partial' WHERE id::text LIKE 'a5100000%';
DO $$ BEGIN
  ASSERT pg_temp.cycle() = 1; ASSERT pg_temp.in_book('ORD-A5000000') = 1; ASSERT pg_temp.listed('ORD-A5100000', 'voucher_waiting');
  RAISE NOTICE 'PASS  7 an order in a packing list goes when it is delivered; a part delivery is listed';
END $$;
UPDATE public.orders SET status = 'cancelled' WHERE id::text LIKE 'a5100000%';
DO $$ BEGIN ASSERT NOT pg_temp.listed('ORD-A5100000', 'voucher_waiting'), 'the entry closes by itself'; END $$;

-- 8 A retailer Tally does not know.
SELECT pg_temp.pay('b5000000', :beta, 7, 'cash'), pg_temp.ord('a6000000', :beta, 20) \gset _
DO $$ BEGIN
  PERFORM pg_temp.later('1 hour'); ASSERT pg_temp.cycle() = 2, 'receipt and sale';
  ASSERT (SELECT count(*) FROM pg_temp.ledgers WHERE name = 'Beta') = 1 AND pg_temp.in_book('ORD-A6000000') = 1 AND pg_temp.in_book('RCPT-B5000000') = 1;
  PERFORM pg_temp.pull(); ASSERT pg_temp.owes('Beta') = 513, 'what it owed before is kept';
  ASSERT pg_temp.cycle() = 0;
  RAISE NOTICE 'PASS  8 a retailer Tally does not know gets its ledger first, and keeps what it owed before';
END $$;

-- 9 Two retailers with one name.
SELECT pg_temp.ord('a7000000', '00000000-0000-0000-0000-000000000011', 1) \gset _
DO $$ BEGIN PERFORM pg_temp.later('1 hour'); ASSERT pg_temp.cycle() = 1; END $$;
SELECT pg_temp.ord('a7100000', '00000000-0000-0000-0000-000000000012', 2), pg_temp.ord('a7200000', '00000000-0000-0000-0000-000000000002', 2) \gset _
DO $$ BEGIN
  PERFORM pg_temp.later('1 hour'); ASSERT pg_temp.cycle() = 0;
  ASSERT pg_temp.listed('ORD-A7100000', 'voucher_waiting') AND pg_temp.listed('ORD-A7200000', 'voucher_waiting');
END $$;
UPDATE public.retailers SET name = 'Own Name' WHERE id = '00000000-0000-0000-0000-000000000012';
DO $$ BEGIN
  ASSERT pg_temp.cycle() = 1, 'it goes once the name is its own'; ASSERT (SELECT party FROM pg_temp.book WHERE voucher = 'ORD-A7100000') = 'Own Name';
  ASSERT NOT pg_temp.listed('ORD-A7100000', 'voucher_waiting');
  RAISE NOTICE 'PASS  9 a name that belongs to another retailer is never used; the order goes when the name is changed';
END $$;

-- 10 UPI.
SELECT pg_temp.pay('b6000000', :alpha, 3, 'upi') \gset _
DO $$ BEGIN ASSERT pg_temp.cycle() = 0; ASSERT pg_temp.listed('RCPT-B6000000', 'voucher_waiting'); END $$;
INSERT INTO public.tally_entity_mappings (tenant_id, mapping_type, app_key, tally_ledger_name) VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'CASH_BANK_LEDGER', 'upi', 'HDFC Bank');
DO $$ BEGIN
  ASSERT pg_temp.cycle() = 1; ASSERT (SELECT account FROM pg_temp.book WHERE voucher = 'RCPT-B6000000') = 'HDFC Bank';
  RAISE NOTICE 'PASS 10 a UPI payment waits for a bank ledger instead of being booked as cash';
END $$;

-- 11 Refused, then retried.
SET tally.mode = 'refuse';
SELECT pg_temp.pay('b7000000', :alpha, 4, 'cash'), pg_temp.pay('b7100000', :alpha, 4, 'cash') \gset _
DO $$ BEGIN
  PERFORM pg_temp.pull(); ASSERT pg_temp.listed('RCPT-B7000000', 'voucher_failed');
  ASSERT pg_temp.owes('Alpha') = (SELECT sum(amount) FROM pg_temp.book WHERE party = 'Alpha') - 8, 'refused payments still lower the balance in QuickApp';
END $$;
DELETE FROM public.retailer_payment_collections WHERE id::text LIKE 'b7100000%';
SET tally.mode = 'ok';
UPDATE public.tally_sync_queue SET status = 'pending', error_message = NULL WHERE status = 'failed'; -- the Retry button
DO $$ BEGIN
  ASSERT pg_temp.cycle() = 1, 'the deleted payment is not sent by a retry'; ASSERT pg_temp.in_book('RCPT-B7000000') = 1; ASSERT NOT pg_temp.listed('RCPT-B7000000', 'voucher_failed');
  RAISE NOTICE 'PASS 11 a refused voucher is listed and can be retried; a deleted one cannot';
END $$;

-- 12 No answer.
SET tally.mode = 'silent';
SELECT pg_temp.pay('b8000000', :alpha, 6, 'cash') \gset _
DO $$ BEGIN
  ASSERT pg_temp.cycle() = 1; PERFORM pg_temp.later('6 minutes'); ASSERT pg_temp.cycle() = 0, 'it is not handed out a second time';
  ASSERT pg_temp.listed('RCPT-B8000000', 'voucher_unconfirmed');
END $$;
SET tally.mode = 'ok';
UPDATE public.tally_sync_queue SET status = 'pending', error_message = NULL WHERE status = 'failed';
DO $$ DECLARE q uuid; BEGIN
  ASSERT pg_temp.cycle() = 0, 'the Retry button does not send it either';
  SELECT id INTO q FROM public.tally_sync_queue WHERE external_id LIKE 'b8000000%';
  BEGIN PERFORM public.tally_confirm_voucher(q, false); RAISE EXCEPTION 'x'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('request.jwt.claim.sub', '11111111-0000-0000-0000-000000000001', false);
  PERFORM public.tally_confirm_voucher(q, false);
  ASSERT pg_temp.cycle() = 1; ASSERT pg_temp.in_book('RCPT-B8000000') = 1; ASSERT NOT pg_temp.listed('RCPT-B8000000', 'voucher_unconfirmed');
  RAISE NOTICE 'PASS 12 a voucher without an answer is listed, not sent again, until an administrator has looked';
END $$;

-- 13 Switches.
UPDATE public.tally_agents SET sync_config = jsonb_set(sync_config, '{rules,receipts_app_to_tally}', 'false');
SELECT pg_temp.pay('b9000000', :alpha, 1, 'cash') \gset _
DO $$ BEGIN ASSERT pg_temp.cycle() = 0; END $$;
UPDATE public.tally_agents SET sync_config = jsonb_set(sync_config, '{rules,receipts_app_to_tally}', 'true');
DO $$ BEGIN ASSERT pg_temp.cycle() = 1; RAISE NOTICE 'PASS 13 nothing is sent while the switch is off, and nothing is lost'; END $$;

-- 14 A rename on its way.
SELECT pg_temp.ord('a8000000', :beta, 9) \gset _
UPDATE public.retailers SET name = 'Beta Stores' WHERE id = :beta;
DO $$ BEGIN
  PERFORM pg_temp.later('1 hour'); ASSERT pg_temp.cycle() = 0, 'only the rename'; ASSERT pg_temp.state('a8000000') = 'waiting';
END $$;
DO $$ BEGIN
  PERFORM pg_temp.pull(); PERFORM pg_temp.cycle(); -- the pull brings the new name ASSERT (SELECT party FROM pg_temp.book WHERE voucher = 'ORD-A8000000') = 'Beta Stores';
  PERFORM pg_temp.pull(); ASSERT pg_temp.owes('Beta Stores') = 522;
  RAISE NOTICE 'PASS 14 an order waits for a rename that is on its way';
END $$;

-- 15 Paid without a payment entry, old records, counter sales.
SELECT pg_temp.ord('a9000000', '00000000-0000-0000-0000-000000000012', 11), pg_temp.ord('a9100000', NULL, 11) \gset _
UPDATE public.orders SET payment_status = 'paid' WHERE id::text LIKE 'a9000000%';
INSERT INTO public.orders (id, retailer_id, total_amount, created_at) VALUES ('a9200000-0000-0000-0000-000000000000', :alpha, 500, now() - interval '60 days');
DO $$ BEGIN
  PERFORM pg_temp.later('1 hour'); ASSERT pg_temp.cycle() = 1; ASSERT pg_temp.listed('ORD-A9000000', 'paid_without_receipt');
  ASSERT pg_temp.state('a9100000') = 'skipped' AND pg_temp.state('a9200000') = 'skipped';
  RAISE NOTICE 'PASS 15 a paid order without a payment is listed; restored history and counter sales are not sent';
END $$;

-- 16 Nothing here stops an order.
ALTER TABLE public.tally_voucher_outbox RENAME TO gone;
SET client_min_messages = error;
SELECT pg_temp.ord('aa000000', :alpha, 11) \gset _
UPDATE public.orders SET status = 'cancelled' WHERE id::text LIKE 'aa000000%';
UPDATE public.retailers SET pending_amount = 1 WHERE id = :alpha;
SET client_min_messages = notice;
ALTER TABLE public.gone RENAME TO tally_voucher_outbox;
DO $$ BEGIN ASSERT EXISTS (SELECT 1 FROM public.orders WHERE id::text LIKE 'aa000000%' AND status = 'cancelled'); RAISE NOTICE 'PASS 16 a fault in this file never stops an order'; END $$;

-- 17 Every voucher once; every balance adds up.
DO $$ DECLARE t timestamptz; ms numeric; BEGIN
  PERFORM pg_temp.pull();
  ASSERT NOT EXISTS (SELECT 1 FROM pg_temp.book GROUP BY voucher HAVING count(*) > 1);
  RAISE NOTICE 'PASS 17 no voucher is in Tally twice after all of this';
  SET LOCAL ROLE authenticated;
  ASSERT (SELECT count(*) FROM public.tally_voucher_outbox) > 0;
  PERFORM set_config('request.jwt.claim.sub', '22222222-0000-0000-0000-000000000002', false);
  ASSERT (SELECT count(*) FROM public.tally_voucher_outbox) = 0;
  BEGIN PERFORM public.tally_note_voucher('SALES_VOUCHER', gen_random_uuid(), NULL, 'voucher_failed', 'x'); RAISE EXCEPTION 'x'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  RESET ROLE;
  RAISE NOTICE 'PASS 18 only system administrators can read it, and browsers cannot call it';
  INSERT INTO public.orders (retailer_id, total_amount) SELECT '00000000-0000-0000-0000-000000000001', 1 FROM generate_series(1, 2000);
  t := clock_timestamp(); PERFORM public.tally_claim_agent_jobs('aaaaaaaa-0000-0000-0000-0000000000a1', 5); ms := extract(epoch FROM clock_timestamp() - t) * 1000;
  ASSERT ms < 500, 'a poll with 2000 waiting orders took ' || ms || ' ms';
  RAISE NOTICE 'PASS 19 a poll with 2000 waiting orders takes % ms', round(ms);
END $$;
