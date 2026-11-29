-- Applied 29 Nov 2026 as migration `squad_missions`.
-- Squad missions: a mission with kind = 'squad' is done together.
--   Business mission: progress = distinct squad members with a counted visit there since starts_at.
--   Place-list mission: progress = mission places visited by any member since starts_at.
-- One reward code per squad (mission_claims.squad_id), readable by every member.
alter table public.missions add column if not exists kind text not null default 'solo';
alter table public.missions drop constraint if exists missions_kind_check;
alter table public.missions add constraint missions_kind_check check (kind in ('solo','squad'));
grant insert (kind) on public.missions to authenticated;

alter table public.mission_claims add column if not exists squad_id uuid references public.squads(id) on delete cascade;
create unique index if not exists mission_claims_squad_uidx on public.mission_claims (mission_id, squad_id) where squad_id is not null;

drop policy if exists mission_claims_read on public.mission_claims;
create policy mission_claims_read on public.mission_claims for select to authenticated using (
  user_id = (select auth.uid())
  or public.is_mission_owner(mission_id)
  or (squad_id is not null and public.is_squad_member(squad_id, (select auth.uid()))));

-- Squad progress (counts only — never which members went where). Caller must be in the squad.
create or replace function public.squad_mission_progress(p_mission uuid, p_squad uuid) returns integer
language plpgsql stable security definer set search_path = public as $$
declare m record; uid uuid := (select auth.uid()); n integer;
begin
  if uid is null or p_squad is null or not is_squad_member(p_squad, uid) then return 0; end if;
  select * into m from missions where id = p_mission;
  if not found then return 0; end if;
  if m.business_id is not null then
    select count(distinct l.user_id) into n from place_visit_log l
      join squad_members sm on sm.squad_id = p_squad and sm.user_id = l.user_id
     where l.place_type = 'business' and l.place_id = m.business_id and l.visited_at >= m.starts_at;
  else
    select count(*) into n from mission_places mp
     where mp.mission_id = p_mission and exists (
       select 1 from place_visits v join squad_members sm on sm.squad_id = p_squad and sm.user_id = v.user_id
        where v.place_type = mp.place_type and v.place_id = mp.place_id and v.last_visited_at >= m.starts_at);
  end if;
  return n;
end $$;
revoke execute on function public.squad_mission_progress(uuid, uuid) from public, anon;
grant execute on function public.squad_mission_progress(uuid, uuid) to authenticated;

-- claim_mission now takes an optional squad (required for squad missions).
drop function if exists public.claim_mission(uuid);
create or replace function public.claim_mission(p_mission uuid, p_squad uuid default null) returns text
language plpgsql security definer set search_path = public as $$
declare m record; uid uuid := (select auth.uid()); c text; taken integer; prog integer;
begin
  if uid is null then raise exception 'NOT_SIGNED_IN' using errcode = '42501'; end if;
  select * into m from missions mi where mi.id = p_mission and mi.is_active and mi.starts_at <= now() and (mi.ends_at is null or mi.ends_at > now())
    and (mi.business_id is null or exists (select 1 from businesses b where b.id = mi.business_id and b.is_active))
    for update of mi;
  if not found then
    select code into c from mission_claims where mission_id = p_mission and (user_id = uid or (squad_id is not null and squad_id = p_squad and is_squad_member(p_squad, uid)));
    if found then return c; end if;
    raise exception 'MISSION_CLOSED' using errcode = 'P0001';
  end if;
  if m.kind = 'squad' then
    if p_squad is null or not is_squad_member(p_squad, uid) then raise exception 'SQUAD_REQUIRED' using errcode = 'P0001'; end if;
    select code into c from mission_claims where mission_id = p_mission and squad_id = p_squad;
    if found then return c; end if;
    prog := squad_mission_progress(p_mission, p_squad);
  else
    select code into c from mission_claims where mission_id = p_mission and user_id = uid;
    if found then return c; end if;
    prog := mission_progress(p_mission);
  end if;
  if prog < m.target_count then raise exception 'NOT_DONE_YET' using errcode = 'P0001'; end if;
  if m.max_claims is not null then
    select count(*) into taken from mission_claims where mission_id = p_mission;
    if taken >= m.max_claims then raise exception 'ALL_CLAIMED' using errcode = 'P0001'; end if;
  end if;
  loop
    c := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
    begin
      insert into mission_claims (mission_id, user_id, code, squad_id)
      values (p_mission, uid, c, case when m.kind = 'squad' then p_squad end);
      return c;
    exception when unique_violation then
      select code into c from mission_claims where mission_id = p_mission
        and (case when m.kind = 'squad' then squad_id = p_squad else user_id = uid end);
      if found then return c; end if;
      -- a user can hold one claim per mission: already claimed it with another squad
      if exists (select 1 from mission_claims where mission_id = p_mission and user_id = uid) then
        raise exception 'ALREADY_CLAIMED_FOR_ANOTHER_SQUAD' using errcode = 'P0001';
      end if;   -- otherwise it was a code collision: loop and try a new code
    end;
  end loop;
end $$;
revoke execute on function public.claim_mission(uuid, uuid) from public, anon;
grant execute on function public.claim_mission(uuid, uuid) to authenticated;
