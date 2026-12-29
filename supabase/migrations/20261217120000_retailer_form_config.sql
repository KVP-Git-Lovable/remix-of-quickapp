-- What a rep must fill in when adding a shop, and the choices in the Retailer
-- Type, Category and Contact Title lists. One row for the whole company; edited
-- from Retailer Management > Form & Lists.
CREATE TABLE public.retailer_form_config (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  retail_types jsonb NOT NULL,
  categories jsonb NOT NULL,
  contact_titles jsonb NOT NULL,
  allow_custom_type boolean NOT NULL DEFAULT false,
  required_fields jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  CONSTRAINT retailer_form_config_lists CHECK (
    jsonb_typeof(retail_types) = 'array' AND jsonb_typeof(categories) = 'array'
    AND jsonb_typeof(contact_titles) = 'array' AND jsonb_typeof(required_fields) = 'array'
    AND retail_types <> '[]'::jsonb AND categories <> '[]'::jsonb AND contact_titles <> '[]'::jsonb
  )
);

ALTER TABLE public.retailer_form_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.retailer_form_config FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON public.retailer_form_config TO authenticated;
GRANT ALL ON public.retailer_form_config TO service_role;

CREATE POLICY retailer_form_config_read ON public.retailer_form_config
  FOR SELECT TO authenticated USING (true);
CREATE POLICY retailer_form_config_edit ON public.retailer_form_config
  FOR UPDATE TO authenticated
  USING (public.user_has_permission(auth.uid(), 'admin_retail_mgmt', 'can_edit'))
  WITH CHECK (public.user_has_permission(auth.uid(), 'admin_retail_mgmt', 'can_edit'));

CREATE TRIGGER update_retailer_form_config_updated_at
  BEFORE UPDATE ON public.retailer_form_config
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Starts with exactly what the two Add Retailer forms offered and demanded.
INSERT INTO public.retailer_form_config (retail_types, categories, contact_titles, required_fields)
VALUES (
  '["Individual stall","Kirana store","Super market","Grocery Store","Convenience Store","Provision Store","General Store","Bakery","Milk Parlour","Hotel","Restaurants","Catering Services","Business Office","Others"]',
  '["Category A","Category B","Category C"]',
  '["Shop owner","Support staff","Family member","Others"]',
  '["phone","gps","retail_type","category","parent_type"]'
);
