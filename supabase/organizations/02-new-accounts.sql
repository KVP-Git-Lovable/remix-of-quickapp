-- STEP 2: GIVE NEW ACCOUNTS A COMPANY AUTOMATICALLY.
-- PREPROD VERSION. Tested on the practice copy only.
-- Preprod's own function, plus the company_id column and the lines marked NEW.
begin;
CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  INSERT INTO public.profiles (id, username, full_name, phone_number, account_type, company_id)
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
    END,
    -- NEW: with one company, use it. With more than one, leave it blank,
    -- so the person sees no company's data instead of the wrong one's.
    (SELECT min(c.id::text)::uuid FROM public.companies c HAVING count(*) = 1)
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$function$;
commit;

-- CHECK: must be 0.
select count(*) as people_without_company from public.profiles where company_id is null;
