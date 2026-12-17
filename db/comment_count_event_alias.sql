-- 17 Dec 2026: comments made from the full-screen event view are saved with
-- entity_type 'event' (the feed card uses 'events'). The counter only counted
-- 'events', so those comments showed as 0. Count both, then recount.
CREATE OR REPLACE FUNCTION public._sync_comment_count()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.entity_type IN ('event','events') THEN
      UPDATE events SET comment_count = comment_count + 1 WHERE id = NEW.entity_id;
    ELSIF NEW.entity_type IN ('post','posts') THEN
      UPDATE posts SET comment_count = comment_count + 1 WHERE id::text = NEW.entity_id;
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    IF OLD.entity_type IN ('event','events') THEN
      UPDATE events SET comment_count = GREATEST(0, comment_count - 1) WHERE id = OLD.entity_id;
    ELSIF OLD.entity_type IN ('post','posts') THEN
      UPDATE posts SET comment_count = GREATEST(0, comment_count - 1) WHERE id::text = OLD.entity_id;
    END IF;
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$function$;
UPDATE events e SET comment_count = s.n FROM (
  SELECT e2.id, (SELECT count(*) FROM comments c WHERE c.entity_id = e2.id AND c.entity_type IN ('event','events'))::int n FROM events e2
) s WHERE s.id = e.id AND e.comment_count IS DISTINCT FROM s.n;
UPDATE posts p SET comment_count = s.n FROM (
  SELECT p2.id, (SELECT count(*) FROM comments c WHERE c.entity_id = p2.id::text AND c.entity_type IN ('post','posts'))::int n FROM posts p2
) s WHERE s.id = p.id AND p.comment_count IS DISTINCT FROM s.n;
