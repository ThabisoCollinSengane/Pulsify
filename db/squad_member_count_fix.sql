-- 30 Nov 2026. trg_squad_member_count already keeps squads.member_count; the column default
-- of 1 plus the creator's member row (and API-side +1s, removed from api/squads) doubled every count.
alter table public.squads alter column member_count set default 0;
update public.squads s set member_count = (select count(*) from public.squad_members m where m.squad_id = s.id)
where member_count is distinct from (select count(*) from public.squad_members m where m.squad_id = s.id);
