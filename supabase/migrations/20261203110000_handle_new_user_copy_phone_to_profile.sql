-- The Create User form sends the phone only as sign-up metadata
-- (auth.users.raw_user_meta_data.phone_number). Nothing copied it to
-- profiles.phone_number, which is what the profile screens read, so every
-- admin-created user showed no phone. Copy it when the profile row is made.
CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  INSERT INTO public.profiles (id, username, full_name, phone_number)
  VALUES (
    NEW.id,
    SPLIT_PART(NEW.email, '@', 1),
    COALESCE(NEW.raw_user_meta_data->>'full_name', SPLIT_PART(NEW.email, '@', 1)),
    COALESCE(
      NULLIF(TRIM(NEW.raw_user_meta_data->>'phone_number'), ''),
      NULLIF(TRIM(NEW.raw_user_meta_data->>'phone'), ''),
      NULLIF(TRIM(NEW.phone), '')
    )
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$function$;

-- Backfill: only profiles that have no phone yet; an existing value is never overwritten.
UPDATE public.profiles p
SET phone_number = NULLIF(TRIM(u.raw_user_meta_data->>'phone_number'), '')
FROM auth.users u
WHERE u.id = p.id
  AND NULLIF(TRIM(p.phone_number), '') IS NULL
  AND NULLIF(TRIM(u.raw_user_meta_data->>'phone_number'), '') IS NOT NULL;
