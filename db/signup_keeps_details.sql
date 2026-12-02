-- Sign-up keeps what people typed (2 Dec 2026).
-- handle_new_user used to save only name, role and marketing choice, so the @handle, phone,
-- city, province, genres and date of birth from /create-account were lost (POST /auth/profile
-- then found the profile already there and returned early). They are all in the sign-up
-- metadata, so copy them here, each one checked. If anything about them is off (taken handle,
-- bad date, ...), fall back to the old minimal profile: a sign-up must never fail because of
-- an optional field. Role rules are unchanged (organizer/business from sign-up, else user).
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  m jsonb := coalesce(NEW.raw_user_meta_data, '{}'::jsonb);
  r text := CASE WHEN m->>'role' IN ('organizer', 'business') THEN m->>'role' ELSE 'user' END;
  fallback_un text := 'user_' || substr(NEW.id::text, 1, 8);
  un text := m->>'username';
  mkt boolean := coalesce(m->>'marketing_opt_in', '') IN ('true', 't', '1');
BEGIN
  BEGIN
    IF un IS NULL OR un !~ '^[A-Za-z0-9_]{3,20}$'
       OR EXISTS (SELECT 1 FROM public.profiles WHERE lower(username) = lower(un)) THEN
      un := fallback_un;
    END IF;
    INSERT INTO public.profiles (id, email, display_name, avatar_url, username, marketing_opt_in, role, is_page,
                                 phone, city, province, genres, dob, created_at, updated_at)
    VALUES (
      NEW.id,
      NEW.email,
      left(COALESCE(nullif(m->>'full_name', ''), split_part(NEW.email, '@', 1)), 80),
      m->>'avatar_url',
      un,
      mkt,
      r, r <> 'user',
      CASE WHEN m->>'phone' ~ '^\+?[0-9 ]{9,16}$' THEN m->>'phone' END,
      left(nullif(trim(m->>'city'), ''), 80),
      left(nullif(trim(m->>'province'), ''), 80),
      CASE WHEN jsonb_typeof(m->'genres') = 'array'
           THEN (SELECT array_agg(left(g, 40)) FROM (SELECT jsonb_array_elements_text(m->'genres') g LIMIT 10) s) END,
      CASE WHEN m->>'dob' ~ '^\d{4}-\d{2}-\d{2}$' AND (m->>'dob')::date BETWEEN '1900-01-01' AND current_date THEN (m->>'dob')::date END,
      NOW(), NOW()
    );
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO public.profiles (id, email, display_name, avatar_url, username, marketing_opt_in, role, is_page, created_at, updated_at)
    VALUES (
      NEW.id, NEW.email,
      left(COALESCE(nullif(m->>'full_name', ''), split_part(NEW.email, '@', 1)), 80),
      m->>'avatar_url', fallback_un,
      mkt,
      r, r <> 'user', NOW(), NOW()
    );
  END;
  RETURN NEW;
END;
$function$;
