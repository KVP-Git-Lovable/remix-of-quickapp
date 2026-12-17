-- An HSN code changed in TallyPrime must not cost a product its GST bracket. Replaces one function of
-- 20261216140000_tally_products_parties_sync.sql; it changes no record.
CREATE OR REPLACE FUNCTION public.tally_write_item_field(p_id uuid, p_field text, p_value text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  CASE p_field
    WHEN 'name' THEN
      UPDATE public.products SET name = p_value WHERE id = p_id;
      UPDATE public.product_variants SET variant_name = p_value WHERE id = p_id;
    WHEN 'description' THEN
      UPDATE public.products SET description = p_value WHERE id = p_id;
      UPDATE public.product_variants SET description = p_value WHERE id = p_id;
    WHEN 'product_number' THEN
      UPDATE public.products p SET product_number = p_value WHERE p.id = p_id AND NOT EXISTS (SELECT 1 FROM public.products o WHERE o.product_number = p_value);
    WHEN 'hsn_code' THEN
      -- A new HSN code clears the tax bracket when hsn_master does not know it. Naming the rate makes sync_product_tax_link() find the bracket again.
      UPDATE public.products SET hsn_code = p_value, gst_percentage = gst_percentage WHERE id = p_id;
      UPDATE public.product_variants SET hsn_code = p_value WHERE id = p_id;
    WHEN 'gst_rate' THEN
      -- The bracket is found again from the rate.
      UPDATE public.products SET tax_master_id = NULL, gst_percentage = p_value::numeric WHERE id = p_id;
      UPDATE public.product_variants SET tax_master_id = NULL, gst_percentage = p_value::numeric WHERE id = p_id;
    WHEN 'standard_price' THEN
      UPDATE public.products SET rate = p_value::numeric WHERE id = p_id;
      UPDATE public.product_variants SET price = p_value::numeric WHERE id = p_id;
    WHEN 'standard_cost' THEN
      UPDATE public.products SET standard_cost = p_value::numeric WHERE id = p_id;
      UPDATE public.product_variants SET standard_cost = p_value::numeric WHERE id = p_id;
    WHEN 'parent_group' THEN
      UPDATE public.products SET category_id = public.tally_category_for(p_value) WHERE id = p_id;
      UPDATE public.product_variants SET category_id = public.tally_category_for(p_value) WHERE id = p_id;
  END CASE;
END;
$$;
