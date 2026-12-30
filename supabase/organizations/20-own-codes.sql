-- STEP 20, together with publishing the app. The same product code, invoice number format and
-- working days may now exist once in EACH organization, instead of once in the whole database.
-- The app of branches all-parts-phone-login and full-rehearsal-fixes needs this step; the app before it needs its undo.
begin;
set local lock_timeout = '5s';
alter table public.invoice_document_settings drop constraint invoice_document_settings_setting_key_key, add constraint invoice_document_settings_setting_key_key unique (company_id, setting_key);
alter table public.products drop constraint products_sku_unique, drop constraint products_sku_key, add constraint products_sku_key unique (company_id, sku);
alter table public.product_variants drop constraint product_variants_sku_key, add constraint product_variants_sku_key unique (company_id, sku);
alter table public.working_days_config drop constraint working_days_config_year_month_key, add constraint working_days_config_year_month_key unique (company_id, year, month);
commit;
