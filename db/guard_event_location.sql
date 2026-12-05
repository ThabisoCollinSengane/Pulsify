-- Event pins must match the town (5 Dec 2026). POST /events and PATCH /events/:id now check the
-- pin against the typed town (checkPinVsTown, lib/shared.js) and refuse a pin far from it.
-- Direct client writes (anon/authenticated supabase client, e.g. the business dashboard or anyone
-- using events_insert_own / events_update_own) skip that check, so they are marked approximate:
-- on INSERT with a pin, or on UPDATE that changes the pin, town or province, location_confidence
-- is capped at 50 (the map draws it dashed, "Approximate location").
-- Base: db/guard_event_counters.sql (30 Nov 2026, newest copy of guard_event_write in the repo).
-- Only the "Pin vs town" block below is new.
-- Undo: run db/guard_event_counters.sql again (restores the previous function body).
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
  -- Pin vs town: client writes skip the server's town check, so they're approximate.
  IF NEW.venue_lat IS NOT NULL AND NEW.venue_lon IS NOT NULL AND NEW.location_confidence > 50
     AND (TG_OP = 'INSERT'
       OR NEW.venue_lat IS DISTINCT FROM OLD.venue_lat
       OR NEW.venue_lon IS DISTINCT FROM OLD.venue_lon
       OR NEW.venue_city IS DISTINCT FROM OLD.venue_city
       OR NEW.venue_province IS DISTINCT FROM OLD.venue_province) THEN
    NEW.location_confidence := 50;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.approved := false; NEW.is_frontline := false; NEW.frontline_rank := NULL;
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
  -- Ranking counters: quietly keep the stored values (triggers and the cron still update them)
  NEW.hype_score := OLD.hype_score; NEW.like_count := OLD.like_count;
  NEW.comment_count := OLD.comment_count; NEW.share_count := OLD.share_count;
  NEW.attendance_count := OLD.attendance_count;
  RETURN NEW;
END $function$;

-- "Wrong location" report reason (event report sheet → /report-event)
ALTER TABLE public.event_reports DROP CONSTRAINT IF EXISTS event_reports_reason_check;
ALTER TABLE public.event_reports ADD CONSTRAINT event_reports_reason_check
  CHECK (reason = ANY (ARRAY['fake_event','stolen_content','i_am_owner','doesnt_exist','inappropriate','other','wrong_location']));
