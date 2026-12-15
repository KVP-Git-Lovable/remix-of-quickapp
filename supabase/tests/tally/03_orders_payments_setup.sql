-- The columns and triggers of the real tables that 20261215180000 touches, and rows from before it. Throwaway database only.
ALTER TABLE public.retailer_payment_collections ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(), ALTER COLUMN collected_at SET DEFAULT now();
CREATE TABLE public.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), retailer_id uuid, total_amount numeric, status text DEFAULT 'confirmed', order_date date DEFAULT CURRENT_DATE,
  created_at timestamptz NOT NULL DEFAULT now(), delivery_status text DEFAULT 'pending', delivered_at timestamptz, payment_status text DEFAULT 'pending',
  amount_collected numeric, invoice_number text, replaces_order_id uuid, replaced_by_order_id uuid);
CREATE TABLE public.invoices (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid, status text);
CREATE TABLE public.retailer_payment_allocations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), collection_id uuid, order_id uuid, amount_applied numeric);
CREATE FUNCTION public.create_invoice_on_order_confirmed() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF NEW.status = 'confirmed' AND NOT EXISTS (SELECT 1 FROM public.invoices WHERE order_id = NEW.id) THEN
    INSERT INTO public.invoices (order_id, status) VALUES (NEW.id, 'generated');
    UPDATE public.orders SET invoice_number = 'INV-1' WHERE id = NEW.id;
  END IF; RETURN NEW; END $$;
CREATE TRIGGER trg_create_invoice_on_order_confirmed AFTER INSERT OR UPDATE OF status ON public.orders FOR EACH ROW EXECUTE FUNCTION public.create_invoice_on_order_confirmed();
CREATE FUNCTION public.sync_order_status_from_delivery_status() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF OLD.delivery_status IS DISTINCT FROM NEW.delivery_status THEN
    NEW.status := CASE NEW.delivery_status WHEN 'in_packing_list' THEN 'processing' WHEN 'dispatched' THEN 'dispatched' WHEN 'delivered' THEN 'delivered' ELSE NEW.status END;
  END IF; RETURN NEW; END $$;
CREATE TRIGGER trg_sync_order_status_from_delivery BEFORE UPDATE ON public.orders FOR EACH ROW EXECUTE FUNCTION public.sync_order_status_from_delivery_status();
-- sync_order_with_items_v2 and apply_retailer_payment_fifo set the retailer's balance.
CREATE FUNCTION public.stub_balance() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  UPDATE public.retailers SET pending_amount = pending_amount + CASE TG_TABLE_NAME WHEN 'orders' THEN (to_jsonb(NEW)->>'total_amount')::numeric ELSE -(to_jsonb(NEW)->>'amount')::numeric END WHERE id = NEW.retailer_id;
  RETURN NULL; END $$;
CREATE TRIGGER stub_balance AFTER INSERT ON public.orders FOR EACH ROW EXECUTE FUNCTION public.stub_balance();
CREATE TRIGGER stub_balance AFTER INSERT ON public.retailer_payment_collections FOR EACH ROW EXECUTE FUNCTION public.stub_balance();
INSERT INTO public.retailers (id, user_id, beat_id, name, address)
SELECT ('00000000-0000-0000-0000-0000000000' || n)::uuid, '11111111-0000-0000-0000-000000000001', 'beat-1', name, '2 New Street'
FROM (VALUES (10, 'Beta'), (11, 'Same Name'), (12, 'Same Name')) v (n, name);
UPDATE public.retailers SET pending_amount = 500 WHERE name = 'Beta'; -- owed from before
DELETE FROM public.tally_sync_queue;
DELETE FROM public.tally_entity_mappings WHERE tally_ledger_name IN ('Beta', 'Same Name'); -- retailers from before the connector: not linked
DELETE FROM public.tally_sync_review;
-- Records from before this file.
INSERT INTO public.orders (id, retailer_id, total_amount, created_at) VALUES ('0a000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000001', 99, now() - interval '1 day');
INSERT INTO public.retailer_payment_collections (id, retailer_id, amount, payment_method) VALUES ('0b000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000001', 99, 'cash');
INSERT INTO public.tally_sync_queue (tenant_id, source_product, direction, record_type, external_id, idempotency_key, payload, status)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'quickapp', 'APP_TO_TALLY', 'RECEIPT_VOUCHER', '0b000000-0000-0000-0000-000000000000', 'quickapp:receipt:0b:boot_1', '{}', 'synced');
