-- Map accuracy (29 Nov 2026): only an admin or the server may mark an event pin
-- "verified" (location_confidence 100). Client writes (organiser/business via the
-- supabase client) are clamped to 90 = "placed by the organiser on the map".
-- Moving the pin of a verified event from the client also drops it to 90.
-- Extends guard_event_write (trg_guard_event_write, BEFORE INSERT OR UPDATE).
CREATE OR REPLACE FUNCTION public.guard_event_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT is_client_call() OR is_admin() THEN RETURN NEW; END IF;
  IF NEW.location_confidence > 90 AND (TG_OP = 'INSERT'
       OR NEW.location_confidence IS DISTINCT FROM OLD.location_confidence
       OR NEW.venue_lat IS DISTINCT FROM OLD.venue_lat
       OR NEW.venue_lon IS DISTINCT FROM OLD.venue_lon) THEN
    NEW.location_confidence := 90;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.approved := false; NEW.is_frontline := false; NEW.frontline_rank := NULL;
    NEW.tickets_sold := 0;
    NEW.commission_rate := (SELECT nullif(regexp_replace(column_default, '::.*$', ''), '')::numeric
                              FROM information_schema.columns
                             WHERE table_schema = 'public' AND table_name = 'events' AND column_name = 'commission_rate');
    RETURN NEW;
  END IF;
  IF NEW.approved IS DISTINCT FROM OLD.approved
     OR NEW.is_frontline IS DISTINCT FROM OLD.is_frontline
     OR NEW.frontline_rank IS DISTINCT FROM OLD.frontline_rank
     OR NEW.commission_rate IS DISTINCT FROM OLD.commission_rate
     OR NEW.tickets_sold IS DISTINCT FROM OLD.tickets_sold
     OR NEW.organiser_id IS DISTINCT FROM OLD.organiser_id THEN
    RAISE EXCEPTION 'not allowed to change approval, ownership or commission fields' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $function$;

-- 90 was not an allowed value (checks were 0/50/80/100). Allow it on events and venues.
ALTER TABLE public.events DROP CONSTRAINT events_location_confidence_check;
ALTER TABLE public.events ADD CONSTRAINT events_location_confidence_check CHECK (location_confidence = ANY (ARRAY[0, 50, 80, 90, 100]));
ALTER TABLE public.venues DROP CONSTRAINT IF EXISTS venues_location_confidence_check;
ALTER TABLE public.venues ADD CONSTRAINT venues_location_confidence_check CHECK (location_confidence = ANY (ARRAY[0, 50, 80, 90, 100]));
