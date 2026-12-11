-- Why an event is waiting in Admin → Events → Pending (11 Dec 2026).
--   location          the organiser's town wasn't found on the map (API, checkPinVsTown)
--   location_changed  a business/organiser moved an approved event's pin or town directly (client UPDATE)
--   new_event         new event from an account whose events need approval (no trial/premium, or a client INSERT)
-- Set by the API (service role) and by guard_event_write for client writes; clients can't choose it.
-- Cleared whenever the event is approved.

alter table public.events add column if not exists pending_reason text
  check (pending_reason in ('location', 'location_changed', 'new_event'));

CREATE OR REPLACE FUNCTION public.guard_event_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.approved THEN NEW.pending_reason := NULL; END IF;
  IF NOT is_client_call() OR is_admin() THEN RETURN NEW; END IF;
  IF NEW.location_confidence > 90 AND (TG_OP = 'INSERT'
       OR NEW.location_confidence IS DISTINCT FROM OLD.location_confidence
       OR NEW.venue_lat IS DISTINCT FROM OLD.venue_lat
       OR NEW.venue_lon IS DISTINCT FROM OLD.venue_lon) THEN
    NEW.location_confidence := 90;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.approved := false; NEW.is_frontline := false; NEW.frontline_rank := NULL;
    NEW.pending_reason := 'new_event';
    NEW.tickets_sold := 0;
    NEW.hype_score := 50; NEW.like_count := 0; NEW.comment_count := 0;
    NEW.share_count := 0; NEW.attendance_count := 0;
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
  IF NEW.venue_lat IS DISTINCT FROM OLD.venue_lat
     OR NEW.venue_lon IS DISTINCT FROM OLD.venue_lon
     OR NEW.venue_city IS DISTINCT FROM OLD.venue_city
     OR NEW.venue_province IS DISTINCT FROM OLD.venue_province THEN
    NEW.pending_reason := CASE WHEN OLD.approved THEN 'location_changed' ELSE coalesce(OLD.pending_reason, 'location_changed') END;
    NEW.approved := false;
  ELSE
    NEW.pending_reason := OLD.pending_reason;
  END IF;
  NEW.hype_score := OLD.hype_score; NEW.like_count := OLD.like_count;
  NEW.comment_count := OLD.comment_count; NEW.share_count := OLD.share_count;
  NEW.attendance_count := OLD.attendance_count;
  RETURN NEW;
END $function$;

-- Undo: restore guard_event_write from db/guard_event_location.sql, then
--   alter table public.events drop column if exists pending_reason;
