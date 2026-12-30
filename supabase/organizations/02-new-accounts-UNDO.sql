-- UNDO STEP 2: puts back the function Preprod had on 28 Dec 2026.
begin;
CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  INSERT INTO public.profiles (id, username, full_name, phone_number, account_type)
  VALUES (
    NEW.id,
    SPLIT_PART(NEW.email, '@', 1),
    COALESCE(NEW.raw_user_meta_data->>'full_name', SPLIT_PART(NEW.email, '@', 1)),
    COALESCE(
      NULLIF(TRIM(NEW.raw_user_meta_data->>'phone_number'), ''),
      NULLIF(TRIM(NEW.raw_user_meta_data->>'phone'), ''),
      NULLIF(TRIM(NEW.phone), '')
    ),
    CASE
      WHEN NEW.raw_user_meta_data->>'account_type'
           IN ('internal','distributor_portal','customer_portal','influencer_portal')
        THEN NEW.raw_user_meta_data->>'account_type'
      WHEN COALESCE(NEW.raw_user_meta_data->>'is_distributor_portal_user','') IN ('true','t','1')
        THEN 'distributor_portal'
      -- Anything not explicitly marked is staff, so a missing flag can never
      -- hide a real person from User Management.
      ELSE 'internal'
    END
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$function$;
commit;
