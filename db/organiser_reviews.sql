-- Organiser ratings + reviews from attendees (18 Dec 2026).
-- Only someone who went to an organiser's event can rate it: a confirmed booking, or an "I'm going"
-- tapped BEFORE the event ended (a going row added afterwards doesn't count, so nobody can mark old
-- events to review them). Once per event, after the last event day (SA date). Reviews are public: the reviewer's
-- name, stars, text and the event they went to show on the organiser's profile.
CREATE TABLE IF NOT EXISTS public.organiser_reviews (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organiser_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL DEFAULT auth.uid() REFERENCES public.profiles(id) ON DELETE CASCADE,
  event_id     text NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  rating       smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body         text CHECK (body IS NULL OR char_length(body) <= 600),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, event_id)
);
CREATE INDEX IF NOT EXISTS organiser_reviews_org_idx ON public.organiser_reviews (organiser_id, created_at DESC);

-- May the signed-in user review this event? (went to it, it's over, and it isn't their own event)
CREATE OR REPLACE FUNCTION public.can_review_event(p_event text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (
    SELECT 1 FROM events e
    WHERE e.id = p_event AND e.organiser_id IS NOT NULL AND e.organiser_id <> auth.uid()
      AND coalesce(e.end_date_local, e.date_local) < (now() AT TIME ZONE 'Africa/Johannesburg')::date
      AND (EXISTS (SELECT 1 FROM event_attendances a WHERE a.event_id = e.id AND a.user_id = auth.uid() AND a.status = 'going'
                     AND a.created_at < ((coalesce(e.end_date_local, e.date_local) + 1)::timestamp AT TIME ZONE 'Africa/Johannesburg'))
        OR EXISTS (SELECT 1 FROM bookings b WHERE b.event_id = e.id AND b.user_id = auth.uid() AND b.status = 'confirmed'))
  )
$$;
REVOKE EXECUTE ON FUNCTION public.can_review_event(text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.can_review_event(text) TO authenticated;

ALTER TABLE public.organiser_reviews ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS orv_select ON public.organiser_reviews;
CREATE POLICY orv_select ON public.organiser_reviews FOR SELECT USING (true);
DROP POLICY IF EXISTS orv_insert ON public.organiser_reviews;
CREATE POLICY orv_insert ON public.organiser_reviews FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()) AND public.can_review_event(event_id)
    AND organiser_id = (SELECT e.organiser_id FROM public.events e WHERE e.id = event_id));
DROP POLICY IF EXISTS orv_update ON public.organiser_reviews;
-- Only rating/body/updated_at are updatable (column grants), so the owner check is enough
CREATE POLICY orv_update ON public.organiser_reviews FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));
DROP POLICY IF EXISTS orv_delete ON public.organiser_reviews;
CREATE POLICY orv_delete ON public.organiser_reviews FOR DELETE TO authenticated
  USING (user_id = (SELECT auth.uid()) OR public.is_admin());

REVOKE ALL ON public.organiser_reviews FROM anon, authenticated;
GRANT SELECT ON public.organiser_reviews TO anon, authenticated;
GRANT INSERT (organiser_id, event_id, rating, body), UPDATE (rating, body, updated_at), DELETE ON public.organiser_reviews TO authenticated;

-- The organiser gets a bell notification for a new review
CREATE OR REPLACE FUNCTION public.trg_notif_on_org_review()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  INSERT INTO public.notifications (user_id, from_user_id, from_display_name, type, entity_type, entity_id, message, data)
  VALUES (NEW.organiser_id, NEW.user_id, public.notif_display_name(NEW.user_id), 'review', 'profile', NEW.organiser_id::text,
    'rated your event ' || repeat('★', NEW.rating), jsonb_build_object('actor_id', NEW.user_id, 'event_id', NEW.event_id, 'rating', NEW.rating));
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.trg_notif_on_org_review() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS trg_notif_on_org_review ON public.organiser_reviews;
CREATE TRIGGER trg_notif_on_org_review AFTER INSERT ON public.organiser_reviews
  FOR EACH ROW EXECUTE FUNCTION public.trg_notif_on_org_review();

-- ── Fix (18 Dec 2026, same day): past events are is_active = false, so clients can't read them through
-- events RLS. The organiser check moves into the definer function, and two definer read functions
-- return only public facts: reviews (+ reviewer name/avatar + event name/date), the caller's rateable
-- events, and an organiser's past approved events.
DROP POLICY IF EXISTS orv_insert ON public.organiser_reviews;
DROP FUNCTION IF EXISTS public.can_review_event(text);
CREATE OR REPLACE FUNCTION public.can_review_event(p_event text, p_org uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (
    SELECT 1 FROM events e
    WHERE e.id = p_event AND e.organiser_id = p_org AND e.organiser_id <> auth.uid() AND e.approved
      AND coalesce(e.end_date_local, e.date_local) < (now() AT TIME ZONE 'Africa/Johannesburg')::date
      AND (EXISTS (SELECT 1 FROM event_attendances a WHERE a.event_id = e.id AND a.user_id = auth.uid() AND a.status = 'going'
                     AND a.created_at < ((coalesce(e.end_date_local, e.date_local) + 1)::timestamp AT TIME ZONE 'Africa/Johannesburg'))
        OR EXISTS (SELECT 1 FROM bookings b WHERE b.event_id = e.id AND b.user_id = auth.uid() AND b.status = 'confirmed'))
  )
$$;
REVOKE EXECUTE ON FUNCTION public.can_review_event(text, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.can_review_event(text, uuid) TO authenticated;
CREATE POLICY orv_insert ON public.organiser_reviews FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()) AND public.can_review_event(event_id, organiser_id));

CREATE OR REPLACE FUNCTION public.organiser_reviews_for(p_org uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT jsonb_build_object(
    'reviews', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', r.id, 'user_id', r.user_id, 'event_id', r.event_id, 'rating', r.rating, 'body', r.body, 'created_at', r.created_at,
        'author', jsonb_build_object('display_name', p.display_name, 'username', p.username, 'avatar_url', p.avatar_url),
        'events', jsonb_build_object('name', e.name, 'date_local', e.date_local)) ORDER BY r.created_at DESC)
      FROM (SELECT * FROM organiser_reviews WHERE organiser_id = p_org ORDER BY created_at DESC LIMIT 200) r
      JOIN profiles p ON p.id = r.user_id LEFT JOIN events e ON e.id = r.event_id), '[]'::jsonb),
    'can_rate', CASE WHEN auth.uid() IS NULL THEN '[]'::jsonb ELSE coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', e.id, 'name', e.name, 'date_local', e.date_local) ORDER BY e.date_local DESC)
      FROM events e WHERE e.organiser_id = p_org AND public.can_review_event(e.id, p_org)), '[]'::jsonb) END)
$$;
REVOKE EXECUTE ON FUNCTION public.organiser_reviews_for(uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.organiser_reviews_for(uuid) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.organiser_past_events(p_org uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT coalesce(jsonb_agg(x ORDER BY x->>'date_local' DESC), '[]'::jsonb) FROM (
    SELECT jsonb_build_object('id', id, 'name', name, 'date_local', date_local, 'image_url', image_url, 'venue_name', venue_name,
      'venue_city', venue_city, 'attendance_count', attendance_count) x
    FROM events WHERE organiser_id = p_org AND approved AND coalesce(status, '') NOT IN ('cancelled', 'postponed')
      AND coalesce(end_date_local, date_local) < (now() AT TIME ZONE 'Africa/Johannesburg')::date
    ORDER BY date_local DESC LIMIT 24) t
$$;
REVOKE EXECUTE ON FUNCTION public.organiser_past_events(uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.organiser_past_events(uuid) TO anon, authenticated;
