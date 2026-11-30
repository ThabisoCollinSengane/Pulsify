-- Account type is chosen once, at sign-up. A fan account can never turn itself into an
-- organiser or business account afterwards (30 Nov 2026).
--  * handle_new_user sets the role from the sign-up form (organizer/business/user only).
--  * guard_profile_write: clients can no longer change role at all (was: user -> organizer/business).
--    Admins and the service role (API) still can.

CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r text := CASE WHEN NEW.raw_user_meta_data->>'role' IN ('organizer', 'business')
                 THEN NEW.raw_user_meta_data->>'role' ELSE 'user' END;
BEGIN
  INSERT INTO public.profiles (id, email, display_name, avatar_url, username, marketing_opt_in, role, is_page, created_at, updated_at)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(NEW.raw_user_meta_data->>'full_name', split_part(NEW.email, '@', 1)),
    NEW.raw_user_meta_data->>'avatar_url',
    'user_' || substr(NEW.id::text, 1, 8),
    COALESCE((NEW.raw_user_meta_data->>'marketing_opt_in')::boolean, false),
    r, r <> 'user',
    NOW(), NOW()
  );
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.guard_profile_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT is_client_call() OR is_admin() THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF coalesce(NEW.role, 'user') NOT IN ('user', 'organizer', 'business') THEN
      RAISE EXCEPTION 'not allowed to set role %', NEW.role USING ERRCODE = '42501';
    END IF;
    NEW.is_verified := false; NEW.subscription_type := NULL; NEW.suspended := false;
    NEW.is_trusted_submitter := false; NEW.verif_status := NULL;
    NEW.premium_expires_at := NULL;
    RETURN NEW;
  END IF;
  IF NEW.role IS DISTINCT FROM OLD.role THEN
    RAISE EXCEPTION 'not allowed to change role' USING ERRCODE = '42501';
  END IF;
  IF NEW.is_verified IS DISTINCT FROM OLD.is_verified
     OR (NEW.verif_status IS DISTINCT FROM OLD.verif_status AND NEW.verif_status IS DISTINCT FROM 'pending')
     OR NEW.subscription_type IS DISTINCT FROM OLD.subscription_type
     OR NEW.trial_expires_at IS DISTINCT FROM OLD.trial_expires_at
     OR NEW.premium_expires_at IS DISTINCT FROM OLD.premium_expires_at
     OR NEW.suspended IS DISTINCT FROM OLD.suspended
     OR NEW.is_trusted_submitter IS DISTINCT FROM OLD.is_trusted_submitter
     OR NEW.email IS DISTINCT FROM OLD.email
     OR NEW.follower_count IS DISTINCT FROM OLD.follower_count
     OR NEW.following_count IS DISTINCT FROM OLD.following_count
     OR NEW.event_count IS DISTINCT FROM OLD.event_count
     OR NEW.referral_code IS DISTINCT FROM OLD.referral_code
     OR NEW.paystack_subaccount_code IS DISTINCT FROM OLD.paystack_subaccount_code
     OR NEW.paystack_account_number IS DISTINCT FROM OLD.paystack_account_number
     OR NEW.paystack_bank_name IS DISTINCT FROM OLD.paystack_bank_name
     OR NEW.whatsapp_phone_id IS DISTINCT FROM OLD.whatsapp_phone_id
     OR NEW.whatsapp_verified IS DISTINCT FROM OLD.whatsapp_verified THEN
    RAISE EXCEPTION 'not allowed to change a protected profile field' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $function$;

-- GrokDurban was an admin (not set by the owner); back to a normal fan account.
UPDATE public.profiles SET role = 'user', is_page = false
 WHERE id = 'c7a7b0c6-8d6e-418a-a6a4-f4efcb0990b0' AND role = 'admin';
