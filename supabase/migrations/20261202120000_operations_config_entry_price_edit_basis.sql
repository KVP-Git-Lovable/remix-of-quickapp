-- Order Entry price editing: which price the rep sees and types — GST-inclusive
-- (the behaviour until now, so it is the default) or GST-exclusive.
ALTER TABLE public.operations_config
  ADD COLUMN IF NOT EXISTS entry_price_edit_basis text NOT NULL DEFAULT 'incl_gst';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'operations_config_entry_price_edit_basis_check') THEN
    ALTER TABLE public.operations_config
      ADD CONSTRAINT operations_config_entry_price_edit_basis_check
      CHECK (entry_price_edit_basis IN ('incl_gst', 'excl_gst'));
  END IF;
END $$;

COMMENT ON COLUMN public.operations_config.entry_price_edit_basis IS
  'Order Entry price field basis when entry_price_edit_enabled: incl_gst (default) or excl_gst.';
