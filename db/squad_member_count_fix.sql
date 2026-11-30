-- 30 Nov 2026. trg_squad_member_count already keeps squads.member_count; the column default
-- of 1 plus the creator's member row (and API-side +1s, removed from api/squads) doubled every count.
alter table public.squads alter column member_count set default 0;
update public.squads s set member_count = (select count(*) from public.squad_members m where m.squad_id = s.id)
where member_count is distinct from (select count(*) from public.squad_members m where m.squad_id = s.id);

-- The trigger (already live; recorded here so the repo matches the database):
CREATE OR REPLACE FUNCTION public._update_squad_member_count()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE squads SET member_count = COALESCE(member_count, 0) + 1 WHERE id = NEW.squad_id;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    UPDATE squads SET member_count = GREATEST(0, COALESCE(member_count, 1) - 1) WHERE id = OLD.squad_id;
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$function$;
DROP TRIGGER IF EXISTS trg_squad_member_count ON public.squad_members;
CREATE TRIGGER trg_squad_member_count AFTER INSERT OR DELETE ON public.squad_members
  FOR EACH ROW EXECUTE FUNCTION _update_squad_member_count();
