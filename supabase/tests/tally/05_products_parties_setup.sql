-- What 20261216140000 needs around it: the real tables, with the columns it reads. Throwaway database only. All data is invented.
CREATE TABLE public.product_categories (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL);
CREATE TABLE public.uom_master (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code text, name text);
CREATE TABLE public.tax_masters (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, cgst_rate numeric, sgst_rate numeric, igst_rate numeric);
ALTER TABLE public.products ADD COLUMN sku text, ADD COLUMN description text, ADD COLUMN category_id uuid, ADD COLUMN is_active boolean DEFAULT true, ADD COLUMN created_at timestamptz DEFAULT now(),
  ADD COLUMN product_number text, ADD COLUMN base_unit text, ADD COLUMN conversion_factor numeric DEFAULT 1, ADD COLUMN barcode text, ADD COLUMN hsn_code text, ADD COLUMN rate numeric DEFAULT 0,
  ADD COLUMN unit text, ADD COLUMN price_basis_uom_id uuid, ADD COLUMN gst_percentage numeric, ADD COLUMN product_type varchar, ADD COLUMN is_discontinued boolean DEFAULT false,
  ADD COLUMN standard_cost numeric, ADD COLUMN tax_master_id uuid;
ALTER TABLE public.product_variants ADD COLUMN sku text, ADD COLUMN is_active boolean DEFAULT true, ADD COLUMN created_at timestamptz DEFAULT now(), ADD COLUMN barcode text, ADD COLUMN hsn_code text,
  ADD COLUMN price numeric, ADD COLUMN variant_name text, ADD COLUMN product_id uuid, ADD COLUMN variant_cost numeric, ADD COLUMN is_discontinued boolean, ADD COLUMN category_id uuid,
  ADD COLUMN gst_percentage numeric, ADD COLUMN tax_master_id uuid, ADD COLUMN price_basis_uom_id uuid, ADD COLUMN base_unit text, ADD COLUMN description text, ADD COLUMN product_type text, ADD COLUMN standard_cost numeric;
CREATE TABLE public.distributors (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, contact_person text, phone text, email text, address text, state text, pincode text, country text, gst_number text,
  credit_limit numeric, created_at timestamptz DEFAULT now());
CREATE TABLE public.inst_accounts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_name text, billing_address text, city text, state text, pincode text, gst_number text, pan_number text, phone text, email text,
  is_active boolean DEFAULT true, created_at timestamptz DEFAULT now());
CREATE TABLE public.vendors (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, contact_name text, contact_phone text, contact_email text, city text, state text, is_approved boolean DEFAULT false, created_at timestamptz DEFAULT now());

INSERT INTO public.product_categories VALUES ('c0000000-0000-0000-0000-000000000001', 'Beverage'), ('c0000000-0000-0000-0000-000000000002', 'Snacks');
INSERT INTO public.uom_master VALUES ('d0000000-0000-0000-0000-000000000001', 'KG', 'Kilogram'), ('d0000000-0000-0000-0000-000000000002', 'G', 'Gram'), ('d0000000-0000-0000-0000-000000000003', 'BOX', 'Box');
INSERT INTO public.tax_masters VALUES ('e0000000-0000-0000-0000-000000000001', 'GST 5%', 2.5, 2.5, 0);
ALTER TABLE public.uom_master ADD COLUMN category text;
UPDATE public.uom_master SET category = CASE code WHEN 'BOX' THEN 'Quantity' ELSE 'Weight' END;
ALTER TABLE public.tax_masters ADD COLUMN total_rate numeric, ADD COLUMN is_active boolean DEFAULT true, ADD COLUMN created_at timestamptz DEFAULT now();
UPDATE public.tax_masters SET total_rate = 5;
CREATE TABLE public.hsn_master (hsn_code text, tax_master_id uuid, is_active boolean DEFAULT true, effective_from date DEFAULT '2026-01-01');
ALTER TABLE public.products ADD COLUMN base_unit_category text NOT NULL DEFAULT 'Quantity' CHECK (base_unit_category IN ('Weight', 'Volume', 'Quantity')), ADD UNIQUE (sku);
CREATE UNIQUE INDEX ON public.products (product_number) WHERE product_number IS NOT NULL;
-- Records that were there before the migration.
INSERT INTO public.products (id, name, sku, category_id, base_unit, unit, hsn_code, gst_percentage, tax_master_id, product_type, rate, standard_cost, updated_at)
VALUES ('f0000000-0000-0000-0000-000000000001', 'Old Tea', 'OT', 'c0000000-0000-0000-0000-000000000001', 'kg', 'kg', '090230', 5, 'e0000000-0000-0000-0000-000000000001', 'Finished Good', 300, 0, '2026-01-01'),
       ('f0000000-0000-0000-0000-000000000002', 'Gone Tea', 'GT', NULL, 'kg', 'kg', NULL, NULL, NULL, NULL, 0, 0, '2026-01-01');
UPDATE public.products SET is_discontinued = true, updated_at = '2026-01-01' WHERE name = 'Gone Tea';
INSERT INTO public.distributors (id, name, phone) VALUES ('f1000000-0000-0000-0000-000000000001', 'Old Distributor', '111'), ('f1000000-0000-0000-0000-000000000002', 'Alpha', '222');
-- A link made by hand, and one for a product TallyPrime never got.
INSERT INTO public.tally_entity_mappings (tenant_id, mapping_type, app_key, tally_ledger_name) VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'STOCK_ITEM', 'f0000000-0000-0000-0000-000000000001', 'Old Tea (Tally)');
DELETE FROM public.tally_sync_queue;
