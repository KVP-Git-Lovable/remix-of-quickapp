-- Order cancel policy: master on/off switch. Defaults to true so cancelling keeps
-- working exactly as before for profiles that already hold action_order_cancel.
ALTER TABLE public.operations_config
  ADD COLUMN IF NOT EXISTS cancel_enabled boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN public.operations_config.cancel_enabled IS
  'Order cancel policy master switch. When false the Cancel Order button is hidden for every profile, whatever action_order_cancel says.';
