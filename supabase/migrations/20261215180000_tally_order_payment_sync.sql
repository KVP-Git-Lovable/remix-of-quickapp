-- =====================================================================
-- New orders and payments go to TallyPrime by themselves.
--
--   orders                        -> SALES_VOUCHER    (net total, no item lines)
--   retailer_payment_collections  -> RECEIPT_VOUCHER
--
-- A trigger writes one row per new record to tally_voucher_outbox. Each time the
-- connector polls, the rows that are due are turned into queue jobs.
-- Needs 20261215160000_tally_ledger_detail_sync.sql. Additive: no existing
-- function, policy or row is changed (one CHECK on tally_sync_review is
-- widened). Applying it queues nothing: records saved before are not sent.
--
-- Rules
--   * QuickApp confirms and invoices an order the moment it is placed. So an
--     order waits order_wait_minutes (15) first; one that is in a packing list
--     or on its way waits until it is delivered. A cancelled or replaced order
--     is not sent.
--   * A record is sent once. A second job for the same order or payment is
--     dropped, whoever queues it: this is what multiplied the receipts in
--     December 2026. A job whose answer was lost is not handed out again.
--   * Only money that was received becomes a receipt. Rows QuickApp writes for
--     its own books (carry_forward, credit_note) and payments that came from
--     Tally are not sent.
--   * A retailer Tally does not know yet gets a ledger first. A name that
--     belongs to another retailer is never used: the record waits and is listed.
--   * What a person has to look at is in tally_sync_review.
--   * While a record is not in Tally yet, the balance pulled from Tally is
--     corrected by it, so that a new credit order stays visible. The same for
--     what a retailer owed from before it got a ledger: Tally does not know that
--     (tally_entity_mappings.balance_outside_tally).
--   * A problem here never stops an order or a payment from being saved.
-- =====================================================================

ALTER TABLE public.tally_sync_review DROP CONSTRAINT IF EXISTS tally_sync_review_reason_check;
ALTER TABLE public.tally_sync_review ADD CONSTRAINT tally_sync_review_reason_check CHECK (reason IN (
  'different_values', 'shared_ledger', 'several_retailers', 'name_in_use', 'same_gst_number', 'no_default_beat', 'error',
  -- For these, field holds the voucher number.
  'voucher_waiting', 'voucher_failed', 'voucher_unconfirmed', 'voucher_changed', 'paid_without_receipt'));

CREATE TABLE IF NOT EXISTS public.tally_voucher_outbox (
  record_type text NOT NULL CHECK (record_type IN ('SALES_VOUCHER', 'RECEIPT_VOUCHER')),
  record_id uuid NOT NULL,
  retailer_id uuid,
  -- waiting: not queued yet. queued: in tally_sync_queue. done: Tally confirmed it. skipped: will not be sent (see note).
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'queued', 'done', 'skipped')),
  note text,
  arrived_at timestamptz NOT NULL DEFAULT now(),
  next_try_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (record_type, record_id)
);
CREATE INDEX IF NOT EXISTS tally_voucher_outbox_due_idx ON public.tally_voucher_outbox (next_try_at) WHERE status = 'waiting';
CREATE INDEX IF NOT EXISTS tally_voucher_outbox_open_idx ON public.tally_voucher_outbox (retailer_id) WHERE status IN ('waiting', 'queued');
ALTER TABLE public.tally_voucher_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tally_voucher_outbox FROM anon, authenticated;
GRANT SELECT ON public.tally_voucher_outbox TO authenticated;
GRANT ALL ON public.tally_voucher_outbox TO service_role;
DROP POLICY IF EXISTS "System admins read the Tally outbox" ON public.tally_voucher_outbox;
CREATE POLICY "System admins read the Tally outbox" ON public.tally_voucher_outbox
  FOR SELECT TO authenticated USING (public.is_system_admin(auth.uid()));

ALTER TABLE public.tally_entity_mappings ADD COLUMN IF NOT EXISTS balance_outside_tally numeric NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS tally_sync_queue_record_idx ON public.tally_sync_queue (record_type, external_id);

CREATE OR REPLACE FUNCTION public.tally_voucher_number(p_record_type text, p_id uuid)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE p_record_type WHEN 'SALES_VOUCHER' THEN 'ORD-' ELSE 'RCPT-' END || upper(left(p_id::text, 8));
$$;

-- Lists a voucher for a person, under its party's name.
CREATE OR REPLACE FUNCTION public.tally_note_voucher(p_record_type text, p_id uuid, p_retailer_id uuid, p_reason text, p_detail text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant_id uuid;
  v_name text;
BEGIN
  SELECT c.id INTO v_tenant_id FROM public.companies c ORDER BY c.created_at LIMIT 1;
  SELECT COALESCE((SELECT m.tally_ledger_name FROM public.tally_entity_mappings m
                   WHERE m.tenant_id = v_tenant_id AND m.mapping_type = 'RETAILER' AND m.app_key = p_retailer_id::text LIMIT 1),
                  (SELECT NULLIF(btrim(r.name), '') FROM public.retailers r WHERE r.id = p_retailer_id), '(no name)') INTO v_name;
  PERFORM public.tally_note_review(v_tenant_id, p_retailer_id, v_name, public.tally_voucher_number(p_record_type, p_id), p_reason, NULL, NULL, p_detail);
END;
$$;

CREATE OR REPLACE FUNCTION public.tally_close_voucher_notes(p_record_type text, p_id uuid, p_reasons text[])
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE public.tally_sync_review SET status = 'resolved', updated_at = now()
  WHERE field = public.tally_voucher_number(p_record_type, p_id) AND reason = ANY (p_reasons) AND status = 'open';
$$;

-- ---------------------------------------------------------------------
-- A record is saved, changed or removed
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tally_voucher_arrived()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_type text := TG_ARGV[0];
BEGIN
  BEGIN
    -- Restored or imported history is not new. (A phone that was offline, or a backdated order, is.)
    INSERT INTO public.tally_voucher_outbox (record_type, record_id, retailer_id, status, note)
    VALUES (v_type, NEW.id, NEW.retailer_id,
      CASE WHEN NEW.created_at < now() - interval '30 days' THEN 'skipped' ELSE 'waiting' END,
      CASE WHEN NEW.created_at < now() - interval '30 days' THEN 'An old record that was restored or imported' END)
    ON CONFLICT DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[tally] % % was saved but will not reach Tally: %', v_type, NEW.id, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

-- May this voucher be in Tally, now or in a moment? Only a refusal is a clear no.
CREATE OR REPLACE FUNCTION public.tally_voucher_is_out(p_record_type text, p_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.tally_sync_queue q
    WHERE q.record_type = p_record_type AND q.external_id = p_id::text AND q.direction = 'APP_TO_TALLY'
      AND (q.status <> 'failed' OR q.error_message LIKE 'TallyPrime did not answer in time%'));
$$;

-- p_gone: the record no longer counts. Otherwise its contents changed.
CREATE OR REPLACE FUNCTION public.tally_voucher_touched(p_record_type text, p_id uuid, p_retailer_id uuid, p_gone boolean, p_what text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_removed integer;
BEGIN
  -- A job of this file that no connector has taken yet, or that Tally refused: take it back, so that "retry" cannot send it.
  DELETE FROM public.tally_sync_queue q
  WHERE q.record_type = p_record_type AND q.external_id = p_id::text AND q.direction = 'APP_TO_TALLY'
    AND q.idempotency_key IN ('quickapp:order:' || p_id::text, 'quickapp:receipt:' || p_id::text)
    AND (q.status = 'pending' OR (q.status = 'failed' AND q.error_message NOT LIKE 'TallyPrime did not answer in time%'));
  GET DIAGNOSTICS v_removed = ROW_COUNT;
  IF public.tally_voucher_is_out(p_record_type, p_id) THEN
    PERFORM public.tally_note_voucher(p_record_type, p_id, p_retailer_id, 'voucher_changed', p_what || ' Correct this voucher in TallyPrime by hand.');
    RETURN;
  END IF;
  UPDATE public.tally_voucher_outbox o
  SET status = CASE WHEN p_gone THEN 'skipped' ELSE 'waiting' END, note = CASE WHEN p_gone THEN p_what END,
      next_try_at = now(), updated_at = now()
  WHERE o.record_type = p_record_type AND o.record_id = p_id AND (o.status = 'waiting' OR v_removed > 0);
  PERFORM public.tally_close_voucher_notes(p_record_type, p_id, ARRAY['voucher_waiting', 'voucher_failed', 'paid_without_receipt']);
END;
$$;

CREATE OR REPLACE FUNCTION public.tally_order_touched()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  BEGIN
    IF TG_OP = 'DELETE' THEN
      PERFORM public.tally_voucher_touched('SALES_VOUCHER', OLD.id, OLD.retailer_id, true, 'The order was deleted in QuickApp.');
    ELSIF NEW.status = 'cancelled' AND NEW.replaced_by_order_id IS NOT NULL AND OLD.replaced_by_order_id IS NOT NULL THEN
      NULL; -- an edit, followed up when it was replaced
    ELSIF NEW.status = 'cancelled' AND NEW.replaced_by_order_id IS NULL AND OLD.status IS DISTINCT FROM 'cancelled' THEN
      PERFORM public.tally_voucher_touched('SALES_VOUCHER', NEW.id, NEW.retailer_id, true, 'The order was cancelled in QuickApp.');
    ELSIF NEW.replaced_by_order_id IS NOT NULL AND OLD.replaced_by_order_id IS NULL THEN
      PERFORM public.tally_voucher_touched('SALES_VOUCHER', NEW.id, NEW.retailer_id, true,
        'The order was edited in QuickApp: its total is now ' || COALESCE((SELECT r.total_amount::text FROM public.orders r WHERE r.id = NEW.replaced_by_order_id), 'unknown') || ' instead of ' || COALESCE(NEW.total_amount::text, 'unknown') || '.');
    ELSIF (NEW.total_amount, NEW.retailer_id) IS DISTINCT FROM (OLD.total_amount, OLD.retailer_id) AND NEW.status IS DISTINCT FROM 'cancelled' THEN
      UPDATE public.tally_voucher_outbox SET retailer_id = NEW.retailer_id WHERE record_type = 'SALES_VOUCHER' AND record_id = NEW.id;
      PERFORM public.tally_voucher_touched('SALES_VOUCHER', NEW.id, NEW.retailer_id, false,
        'The order was changed in QuickApp: its total is now ' || COALESCE(NEW.total_amount::text, 'unknown') || ' instead of ' || COALESCE(OLD.total_amount::text, 'unknown') || '.');
    ELSIF NEW.delivery_status IS DISTINCT FROM OLD.delivery_status THEN
      UPDATE public.tally_voucher_outbox SET next_try_at = now() WHERE record_type = 'SALES_VOUCHER' AND record_id = NEW.id AND status = 'waiting';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[tally] a change of order % was saved but not followed up for Tally: %', OLD.id, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.tally_payment_touched()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  BEGIN
    IF TG_OP = 'DELETE' THEN
      PERFORM public.tally_voucher_touched('RECEIPT_VOUCHER', OLD.id, OLD.retailer_id, true, 'The payment was deleted in QuickApp.');
    ELSIF (NEW.amount, NEW.retailer_id, NEW.payment_method) IS DISTINCT FROM (OLD.amount, OLD.retailer_id, OLD.payment_method) THEN
      UPDATE public.tally_voucher_outbox SET retailer_id = NEW.retailer_id WHERE record_type = 'RECEIPT_VOUCHER' AND record_id = NEW.id;
      PERFORM public.tally_voucher_touched('RECEIPT_VOUCHER', NEW.id, NEW.retailer_id, false,
        format('The payment was changed in QuickApp: %s %s instead of %s %s.', NEW.payment_method, NEW.amount, OLD.payment_method, OLD.amount));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[tally] a change of payment % was saved but not followed up for Tally: %', OLD.id, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS tally_order_arrived ON public.orders;
CREATE TRIGGER tally_order_arrived AFTER INSERT ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.tally_voucher_arrived('SALES_VOUCHER');
DROP TRIGGER IF EXISTS tally_order_touched ON public.orders;
-- Not "UPDATE OF status": a trigger of QuickApp sets status from delivery_status, and such a column is not in that list.
CREATE TRIGGER tally_order_touched AFTER UPDATE ON public.orders FOR EACH ROW
  WHEN ((OLD.status, OLD.delivery_status, OLD.total_amount, OLD.retailer_id, OLD.replaced_by_order_id)
        IS DISTINCT FROM (NEW.status, NEW.delivery_status, NEW.total_amount, NEW.retailer_id, NEW.replaced_by_order_id))
  EXECUTE FUNCTION public.tally_order_touched();
DROP TRIGGER IF EXISTS tally_order_deleted ON public.orders;
CREATE TRIGGER tally_order_deleted AFTER DELETE ON public.orders FOR EACH ROW EXECUTE FUNCTION public.tally_order_touched();

DROP TRIGGER IF EXISTS tally_payment_arrived ON public.retailer_payment_collections;
CREATE TRIGGER tally_payment_arrived AFTER INSERT ON public.retailer_payment_collections
  FOR EACH ROW EXECUTE FUNCTION public.tally_voucher_arrived('RECEIPT_VOUCHER');
DROP TRIGGER IF EXISTS tally_payment_touched ON public.retailer_payment_collections;
CREATE TRIGGER tally_payment_touched AFTER UPDATE OR DELETE ON public.retailer_payment_collections
  FOR EACH ROW EXECUTE FUNCTION public.tally_payment_touched();

-- ---------------------------------------------------------------------
-- Which ledger
-- ---------------------------------------------------------------------
-- New orders minus new payments of a retailer that are not in Tally yet.
CREATE OR REPLACE FUNCTION public.tally_unsent(p_retailer_id uuid)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE(sum(CASE
      WHEN o.record_type = 'SALES_VOUCHER' THEN (SELECT s.total_amount FROM public.orders s WHERE s.id = o.record_id AND s.status IS DISTINCT FROM 'cancelled' AND s.replaced_by_order_id IS NULL)
      ELSE (SELECT -p.amount FROM public.retailer_payment_collections p WHERE p.id = o.record_id
            AND lower(btrim(COALESCE(p.payment_method, 'cash'))) NOT IN ('tally', 'carry_forward', 'credit_note', 'credit')) END), 0)
  FROM public.tally_voucher_outbox o WHERE o.retailer_id = p_retailer_id AND o.status IN ('waiting', 'queued');
$$;

-- The ledger of a retailer, or why its records have to wait. A retailer that is not in Tally yet is sent first.
CREATE OR REPLACE FUNCTION public.tally_voucher_party(p_tenant_id uuid, p_config jsonb, p_retailer_id uuid, OUT ledger text, OUT problem text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_retailer public.retailers%ROWTYPE;
  v_fields jsonb;
  v_job record;
BEGIN
  SELECT * INTO v_retailer FROM public.retailers WHERE id = p_retailer_id;
  v_fields := public.tally_retailer_fields(v_retailer);
  IF v_fields->>'name' IS NULL THEN problem := 'The retailer has no name, or no longer exists.'; RETURN; END IF;

  SELECT m.tally_ledger_name INTO ledger FROM public.tally_entity_mappings m
  WHERE m.tenant_id = p_tenant_id AND m.source_product = 'quickapp' AND m.mapping_type = 'RETAILER' AND m.app_key = p_retailer_id::text;
  IF ledger IS NOT NULL THEN
    IF public.tally_ledger_is_shared(p_tenant_id, ledger) THEN
      problem := 'Several retailers are linked to the ledger "' || ledger || '". Give them different names.'; RETURN;
    END IF;
    -- A rename that is on its way: the old name may be gone by the time the voucher arrives.
    SELECT q.status, q.payload->>'previous_name' AS previous_name INTO v_job FROM public.tally_sync_queue q
    WHERE q.record_type = 'LEDGER' AND q.external_id = p_retailer_id::text AND q.tenant_id = p_tenant_id AND q.direction = 'APP_TO_TALLY'
    ORDER BY q.created_at DESC LIMIT 1;
    IF v_job.previous_name = ledger AND v_job.status <> 'failed' THEN problem := ''; END IF; -- '': wait, nothing to report
    RETURN;
  END IF;

  IF COALESCE(p_config->'rules'->>'retailers_app_to_tally', 'true') = 'false' THEN
    problem := 'The retailer is not in TallyPrime, and sending retailers is switched off.'; RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('tally_ledger_details:' || p_tenant_id::text, 0));
  IF EXISTS (SELECT 1 FROM public.tally_entity_mappings m JOIN public.retailers r ON r.id::text = m.app_key
             WHERE m.tenant_id = p_tenant_id AND m.mapping_type = 'RETAILER' AND lower(btrim(m.tally_ledger_name)) = lower(v_fields->>'name')) THEN
    problem := 'Another retailer with the name "' || (v_fields->>'name') || '" already uses that ledger. Give this one a name of its own.'; RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.tally_masters_cache c
             WHERE c.tenant_id = p_tenant_id AND c.master_type = 'LEDGER' AND lower(btrim(c.name)) = lower(v_fields->>'name')) THEN
    problem := 'TallyPrime already has a ledger "' || (v_fields->>'name') || '" that is not linked to this retailer.'; RETURN;
  END IF;
  INSERT INTO public.tally_entity_mappings (tenant_id, source_product, mapping_type, app_key, tally_ledger_name, balance_outside_tally)
  VALUES (p_tenant_id, 'quickapp', 'RETAILER', p_retailer_id::text, v_fields->>'name',
    -- What it owes from older orders. The new ledger starts at zero.
    COALESCE(v_retailer.pending_amount, 0) - public.tally_unsent(p_retailer_id));
  PERFORM public.tally_queue_ledger(p_tenant_id, p_retailer_id, v_fields);
  ledger := v_fields->>'name';
END;
$$;

-- ---------------------------------------------------------------------
-- Outbox -> queue, each time the connector polls
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tally_send_voucher(p_tenant_id uuid, p_config jsonb, p_row public.tally_voucher_outbox)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_payment public.retailer_payment_collections%ROWTYPE;
  v_method text;
  v_party record;
  v_skip text;
  v_wait text;        -- wait and list it; '' is wait without a word
  v_until timestamptz := now() + interval '5 minutes';
  v_sales boolean := p_row.record_type = 'SALES_VOUCHER';
  v_ledger text;
  v_payload jsonb;
  v_sent uuid;
BEGIN
  IF COALESCE(p_config->'rules'->>(CASE WHEN v_sales THEN 'invoices_app_to_tally' ELSE 'receipts_app_to_tally' END), 'true') = 'false' THEN
    v_wait := ''; -- switched off: kept until it is switched on again
  ELSIF v_sales THEN
    SELECT * INTO v_order FROM public.orders WHERE id = p_row.record_id;
    IF NOT FOUND OR v_order.status = 'cancelled' THEN v_skip := 'Cancelled or deleted before it was sent';
    ELSIF v_order.replaced_by_order_id IS NOT NULL THEN v_skip := 'Replaced by an edited order before it was sent';
    ELSIF v_order.retailer_id IS NULL THEN v_skip := 'A counter sale without a retailer';
    ELSIF COALESCE(v_order.total_amount, 0) <= 0 THEN v_skip := 'It has no amount';
    ELSIF v_order.delivery_status = 'partial' THEN v_wait := 'Only a part was delivered. Enter this sale in TallyPrime by hand, with what was delivered.';
    ELSIF v_order.delivery_status IS DISTINCT FROM 'delivered' AND v_order.delivered_at IS NULL THEN
      IF COALESCE(v_order.delivery_status, 'pending') <> 'pending' OR v_order.status IS DISTINCT FROM 'confirmed'
         OR NOT EXISTS (SELECT 1 FROM public.invoices i WHERE i.order_id = v_order.id AND i.status <> 'cancelled') THEN
        v_wait := '';
      ELSIF now() < p_row.arrived_at + make_interval(mins => COALESCE(NULLIF(p_config->>'order_wait_minutes', '')::integer, 15)) THEN
        v_wait := '';
        v_until := p_row.arrived_at + make_interval(mins => COALESCE(NULLIF(p_config->>'order_wait_minutes', '')::integer, 15));
      END IF;
    END IF;
    IF v_skip IS NULL AND v_wait IS NULL AND v_order.replaces_order_id IS NOT NULL THEN
      -- An edited order. If any earlier version has gone to Tally, that voucher is corrected there; a second one would count the sale twice.
      WITH RECURSIVE earlier AS (
        SELECT o.id, o.replaces_order_id, 1 AS n FROM public.orders o WHERE o.id = v_order.replaces_order_id
        UNION ALL SELECT o.id, o.replaces_order_id, e.n + 1 FROM public.orders o JOIN earlier e ON o.id = e.replaces_order_id WHERE e.n < 50)
      SELECT e.id INTO v_sent FROM earlier e
      WHERE public.tally_voucher_is_out('SALES_VOUCHER', e.id) LIMIT 1;
      IF v_sent IS NOT NULL THEN
        v_skip := 'An edit of ' || public.tally_voucher_number('SALES_VOUCHER', v_sent) || ', which is already in TallyPrime';
        PERFORM public.tally_note_voucher('SALES_VOUCHER', v_sent, v_order.retailer_id, 'voucher_changed',
          'The order was edited in QuickApp: its total is now ' || v_order.total_amount || '. Correct this voucher in TallyPrime by hand.');
      END IF;
    END IF;
  ELSE
    SELECT * INTO v_payment FROM public.retailer_payment_collections WHERE id = p_row.record_id;
    v_method := lower(btrim(COALESCE(v_payment.payment_method, 'cash')));
    IF v_payment.id IS NULL THEN v_skip := 'Deleted before it was sent';
    ELSIF v_method IN ('tally', 'carry_forward', 'credit_note', 'credit') OR v_payment.notes LIKE 'Tally receipt %' THEN v_skip := 'Not money that was received in QuickApp (' || v_method || ')';
    ELSIF COALESCE(v_payment.amount, 0) <= 0 THEN v_skip := 'It has no amount';
    ELSE
      SELECT m.tally_ledger_name INTO v_ledger FROM public.tally_entity_mappings m
      WHERE m.tenant_id = p_tenant_id AND m.source_product = 'quickapp' AND m.mapping_type = 'CASH_BANK_LEDGER'
        AND m.app_key = CASE v_method WHEN 'cash' THEN 'default' ELSE v_method END;
      IF v_ledger IS NULL AND v_method = 'cash' THEN v_ledger := 'Cash'; END IF;
      IF v_ledger IS NULL THEN v_wait := 'No TallyPrime ledger is chosen for payments by ' || v_method || '.'; END IF;
    END IF;
  END IF;

  IF v_skip IS NULL AND v_wait IS NULL THEN
    SELECT * INTO v_party FROM public.tally_voucher_party(p_tenant_id, p_config, COALESCE(v_order.retailer_id, v_payment.retailer_id));
    v_wait := v_party.problem;
  END IF;

  IF v_skip IS NOT NULL OR v_wait IS NOT NULL THEN
    UPDATE public.tally_voucher_outbox SET status = CASE WHEN v_skip IS NOT NULL THEN 'skipped' ELSE 'waiting' END,
      note = COALESCE(v_skip, NULLIF(v_wait, '')), next_try_at = v_until, updated_at = now()
    WHERE record_type = p_row.record_type AND record_id = p_row.record_id;
    IF v_skip IS NOT NULL THEN
      PERFORM public.tally_close_voucher_notes(p_row.record_type, p_row.record_id, ARRAY['voucher_waiting']);
    ELSIF v_wait <> '' THEN
      PERFORM public.tally_note_voucher(p_row.record_type, p_row.record_id, p_row.retailer_id, 'voucher_waiting', v_wait);
    END IF;
    RETURN;
  END IF;

  IF v_sales THEN
    v_payload := jsonb_build_object(
      'date', to_char(COALESCE(v_order.order_date, (v_order.created_at AT TIME ZONE 'Asia/Kolkata')::date), 'YYYY-MM-DD'),
      'narration', 'QuickApp Order ' || v_order.id::text || COALESCE(' | Invoice ' || NULLIF(v_order.invoice_number, ''), ''),
      'total_amount', round(v_order.total_amount, 2), 'discount_amount', 0, 'items', '[]'::jsonb, 'taxes', '[]'::jsonb,
      'sales_ledger_name', COALESCE((SELECT m.tally_ledger_name FROM public.tally_entity_mappings m WHERE m.tenant_id = p_tenant_id
        AND m.source_product = 'quickapp' AND m.mapping_type = 'SALES_LEDGER' AND m.app_key = 'default'), 'Sales'),
      'discount_ledger_name', 'Discount', 'round_off_ledger_name', 'Round Off');
  ELSE
    v_payload := jsonb_build_object(
      'date', to_char(COALESCE(v_payment.collected_at, v_payment.created_at) AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD'),
      'narration', 'QuickApp ' || v_method || ' collection ' || v_payment.id::text,
      'amount', round(v_payment.amount, 2), 'cash_bank_ledger_name', v_ledger);
  END IF;
  INSERT INTO public.tally_sync_queue (tenant_id, source_product, direction, record_type, external_id, idempotency_key, payload, created_at)
  VALUES (p_tenant_id, 'quickapp', 'APP_TO_TALLY', p_row.record_type, p_row.record_id::text,
    -- One key per record, always the same.
    CASE WHEN v_sales THEN 'quickapp:order:' ELSE 'quickapp:receipt:' END || p_row.record_id::text,
    -- No party_details: a ledger that is missing is an error here, not a reason to make one.
    v_payload || jsonb_build_object('voucher_number', public.tally_voucher_number(p_row.record_type, p_row.record_id), 'party_ledger_name', v_party.ledger),
    clock_timestamp()) -- after the ledger queued above
  ON CONFLICT (tenant_id, idempotency_key) DO NOTHING;
  v_skip := CASE WHEN NOT FOUND THEN 'It was already sent by an earlier job' END;
  UPDATE public.tally_voucher_outbox SET status = CASE WHEN v_skip IS NULL THEN 'queued' ELSE 'skipped' END, note = v_skip, updated_at = now()
  WHERE record_type = p_row.record_type AND record_id = p_row.record_id;
  PERFORM public.tally_close_voucher_notes(p_row.record_type, p_row.record_id, ARRAY['voucher_waiting']);

  IF v_sales AND (v_order.payment_status = 'paid' OR COALESCE(v_order.amount_collected, 0) > 0)
     AND NOT EXISTS (SELECT 1 FROM public.retailer_payment_allocations a WHERE a.order_id = v_order.id)
     AND NOT EXISTS (SELECT 1 FROM public.retailer_payment_collections c WHERE c.retailer_id = v_order.retailer_id
                     AND c.created_at BETWEEN v_order.created_at - interval '1 hour' AND now()) THEN
    PERFORM public.tally_note_voucher('SALES_VOUCHER', v_order.id, v_order.retailer_id, 'paid_without_receipt',
      'QuickApp shows this order as paid but has no payment entry for it. TallyPrime will show it as owed until the receipt is entered.');
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.tally_send_due_vouchers()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_row public.tally_voucher_outbox%ROWTYPE;
BEGIN
  IF NEW.token_hash IS NULL THEN RETURN NULL; END IF;
  BEGIN
    -- A voucher that a connector took and never answered for may be in Tally. Jobs older than
    -- 5 minutes are handed out again by the statement that follows this trigger: not these.
    UPDATE public.tally_sync_queue q
    SET status = 'failed', locked_at = NULL, error_message = 'TallyPrime did not answer in time. The connector did not report back, so the voucher may or may not have been saved: check in TallyPrime.'
    WHERE q.tenant_id = NEW.tenant_id AND q.status = 'processing' AND q.direction = 'APP_TO_TALLY'
      AND q.record_type IN ('SALES_VOUCHER', 'RECEIPT_VOUCHER') AND q.locked_at <= now() - interval '5 minutes';
  EXCEPTION WHEN OTHERS THEN RAISE WARNING '[tally] unanswered vouchers were not checked: %', SQLERRM;
  END;

  -- Orders carry no company, so this works in a single-company database only.
  IF (SELECT count(*) FROM (SELECT 1 FROM public.companies LIMIT 2) c) <> 1
     OR NOT EXISTS (SELECT 1 FROM public.companies c WHERE c.id = NEW.tenant_id) THEN RETURN NULL; END IF;
  FOR v_row IN SELECT * FROM public.tally_voucher_outbox WHERE status = 'waiting' AND next_try_at <= now()
               ORDER BY next_try_at, record_type DESC LIMIT 50 FOR UPDATE SKIP LOCKED LOOP
    BEGIN
      PERFORM public.tally_send_voucher(NEW.tenant_id, COALESCE(NEW.sync_config, '{}'::jsonb), v_row);
    EXCEPTION WHEN OTHERS THEN
      BEGIN
        UPDATE public.tally_voucher_outbox SET note = left(SQLERRM, 500), next_try_at = now() + interval '5 minutes', updated_at = now()
        WHERE record_type = v_row.record_type AND record_id = v_row.record_id;
        PERFORM public.tally_note_voucher(v_row.record_type, v_row.record_id, v_row.retailer_id, 'voucher_waiting', left(SQLERRM, 500));
      EXCEPTION WHEN OTHERS THEN RAISE WARNING '[tally] % % was not queued: %', v_row.record_type, v_row.record_id, SQLERRM;
      END;
    END;
  END LOOP;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS tally_agent_sends_vouchers ON public.tally_agents;
CREATE TRIGGER tally_agent_sends_vouchers
  AFTER UPDATE OF last_heartbeat_at ON public.tally_agents
  FOR EACH ROW EXECUTE FUNCTION public.tally_send_due_vouchers();

-- ---------------------------------------------------------------------
-- The queue: never twice, and what became of it
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tally_voucher_once()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- "Retry failed jobs" must not send a voucher again that may be in Tally.
    IF NEW.status = 'pending' AND OLD.status = 'failed' AND OLD.error_message LIKE 'TallyPrime did not answer in time%' THEN RETURN NULL; END IF;
    RETURN NEW;
  END IF;
  IF NEW.external_id IS NULL THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('tally_voucher:' || NEW.record_type || ':' || NEW.external_id, 0));
  IF EXISTS (SELECT 1 FROM public.tally_sync_queue q WHERE q.record_type = NEW.record_type AND q.external_id = NEW.external_id
             AND q.tenant_id = NEW.tenant_id AND q.source_product = NEW.source_product AND q.direction = 'APP_TO_TALLY') THEN RETURN NULL; END IF;
  -- A payment that came from Tally does not go back.
  IF NEW.record_type = 'RECEIPT_VOUCHER' AND EXISTS (SELECT 1 FROM public.retailer_payment_collections c WHERE c.id::text = NEW.external_id
             AND (c.payment_method IN ('TALLY', 'carry_forward', 'credit_note') OR c.notes LIKE 'Tally receipt %')) THEN RETURN NULL; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS tally_voucher_once ON public.tally_sync_queue;
CREATE TRIGGER tally_voucher_once BEFORE INSERT OR UPDATE OF status ON public.tally_sync_queue FOR EACH ROW
  WHEN (NEW.direction = 'APP_TO_TALLY' AND NEW.record_type IN ('SALES_VOUCHER', 'RECEIPT_VOUCHER'))
  EXECUTE FUNCTION public.tally_voucher_once();

CREATE OR REPLACE FUNCTION public.tally_voucher_answered()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_row public.tally_voucher_outbox%ROWTYPE;
BEGIN
  BEGIN
    SELECT * INTO v_row FROM public.tally_voucher_outbox o WHERE o.record_type = NEW.record_type AND o.record_id = NEW.external_id::uuid;
    IF NOT FOUND THEN RETURN NULL; END IF; -- queued by hand, before this existed
    IF NEW.status = 'synced' THEN
      UPDATE public.tally_voucher_outbox SET status = 'done', note = NULL, updated_at = now() WHERE record_type = v_row.record_type AND record_id = v_row.record_id;
      PERFORM public.tally_close_voucher_notes(v_row.record_type, v_row.record_id, ARRAY['voucher_waiting', 'voucher_failed', 'voucher_unconfirmed']);
    ELSE
      PERFORM public.tally_close_voucher_notes(v_row.record_type, v_row.record_id, ARRAY['voucher_failed', 'voucher_unconfirmed']);
      PERFORM public.tally_note_voucher(v_row.record_type, v_row.record_id, v_row.retailer_id,
        CASE WHEN NEW.error_message LIKE 'TallyPrime did not answer in time%' THEN 'voucher_unconfirmed' ELSE 'voucher_failed' END, left(NEW.error_message, 500));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[tally] the answer for % % was not followed up: %', NEW.record_type, NEW.external_id, SQLERRM;
  END;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS tally_voucher_answered ON public.tally_sync_queue;
CREATE TRIGGER tally_voucher_answered AFTER UPDATE OF status ON public.tally_sync_queue FOR EACH ROW
  WHEN (NEW.direction = 'APP_TO_TALLY' AND NEW.record_type IN ('SALES_VOUCHER', 'RECEIPT_VOUCHER')
        AND NEW.status IN ('synced', 'failed') AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.tally_voucher_answered();

-- ---------------------------------------------------------------------
-- What a retailer owes, while something is still on its way
-- ---------------------------------------------------------------------
-- tally_ack_agent_job writes Tally's balance to retailers.pending_amount. It first stores the pulled ledger, which marks the transaction.
CREATE OR REPLACE FUNCTION public.tally_balances_arriving()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM set_config('app.tally_balances', 'on', true);
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS tally_balances_arriving ON public.tally_masters_cache;
CREATE TRIGGER tally_balances_arriving AFTER INSERT OR UPDATE ON public.tally_masters_cache
  FOR EACH STATEMENT EXECUTE FUNCTION public.tally_balances_arriving();

CREATE OR REPLACE FUNCTION public.tally_add_unsent()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_unsent numeric;
BEGIN
  BEGIN
    SELECT public.tally_unsent(NEW.id) + COALESCE((SELECT sum(m.balance_outside_tally) FROM public.tally_entity_mappings m
      WHERE m.mapping_type = 'RETAILER' AND m.app_key = NEW.id::text), 0) INTO v_unsent;
    IF v_unsent <> 0 THEN
      NEW.pending_amount := NEW.pending_amount + v_unsent;
      IF NEW.pending_amount IS NOT DISTINCT FROM OLD.pending_amount THEN RETURN NULL; END IF; -- already right
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[tally] the balance of retailer % does not include what is on its way: %', NEW.id, SQLERRM;
  END;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS tally_add_unsent ON public.retailers;
CREATE TRIGGER tally_add_unsent BEFORE UPDATE OF pending_amount ON public.retailers FOR EACH ROW
  WHEN (current_setting('app.tally_balances', true) = 'on' AND NEW.pending_amount IS DISTINCT FROM OLD.pending_amount)
  EXECUTE FUNCTION public.tally_add_unsent();

-- ---------------------------------------------------------------------
-- After looking in TallyPrime: is an unconfirmed voucher there?
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tally_confirm_voucher(p_queue_id uuid, p_in_tally boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_system_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Only system administrators can confirm a Tally voucher' USING ERRCODE = '42501';
  END IF;
  IF p_in_tally IS NULL THEN RAISE EXCEPTION 'Say whether the voucher is in TallyPrime' USING ERRCODE = '22023'; END IF;
  UPDATE public.tally_sync_queue q
  SET status = CASE WHEN p_in_tally THEN 'synced' ELSE 'failed' END, synced_at = CASE WHEN p_in_tally THEN now() END,
      error_message = CASE WHEN p_in_tally THEN NULL ELSE 'Checked: not in TallyPrime' END
  WHERE q.id = p_queue_id AND q.status = 'failed' AND q.record_type IN ('SALES_VOUCHER', 'RECEIPT_VOUCHER')
    AND q.error_message LIKE 'TallyPrime did not answer in time%';
  IF NOT FOUND THEN RAISE EXCEPTION 'This voucher is not waiting for a check' USING ERRCODE = 'P0002'; END IF;
  IF NOT p_in_tally THEN UPDATE public.tally_sync_queue SET status = 'pending', error_message = NULL, locked_by = NULL WHERE id = p_queue_id; END IF;
END;
$$;

REVOKE ALL ON FUNCTION
  public.tally_voucher_number(text, uuid), public.tally_note_voucher(text, uuid, uuid, text, text), public.tally_close_voucher_notes(text, uuid, text[]),
  public.tally_voucher_arrived(), public.tally_voucher_touched(text, uuid, uuid, boolean, text), public.tally_order_touched(), public.tally_payment_touched(),
  public.tally_voucher_is_out(text, uuid), public.tally_unsent(uuid), public.tally_voucher_party(uuid, jsonb, uuid), public.tally_send_voucher(uuid, jsonb, public.tally_voucher_outbox), public.tally_send_due_vouchers(),
  public.tally_voucher_once(), public.tally_voucher_answered(), public.tally_balances_arriving(), public.tally_add_unsent(), public.tally_confirm_voucher(uuid, boolean)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tally_confirm_voucher(uuid, boolean) TO authenticated;
