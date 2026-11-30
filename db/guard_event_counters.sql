-- Clients can't fake an event's ranking: hype score and engagement counters are set by
-- triggers / the 6am cron only (30 Nov 2026). Before this, a business could insert its own
-- event with hype_score 100 and jump the feed until the next recompute.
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
