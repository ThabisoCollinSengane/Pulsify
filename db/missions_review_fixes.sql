-- Applied 29 Nov 2026 as migration `missions_review_fixes` (reviewer findings on db/missions.sql).
-- 1. place_visit_log: one row per counted visit (same 6-hour rule as place_visits.visits), so
--    business missions count only visits made after they started. Private; written only by
--    record_place_visit.
-- 2. Missions of inactive businesses are hidden from the public.
-- 3. ends_at must be after starts_at; at most 5 active missions per business.
-- 4. claim_mission locks the mission row so concurrent claims can't overshoot max_claims.
create table if not exists public.place_visit_log (
  user_id    uuid not null references public.profiles(id) on delete cascade,
  place_type text not null,
  place_id   text not null,
  visited_at timestamptz not null default now()
);
create index if not exists place_visit_log_user_idx on public.place_visit_log (user_id, place_type, place_id, visited_at);
alter table public.place_visit_log enable row level security;
drop policy if exists place_visit_log_own on public.place_visit_log;
create policy place_visit_log_own on public.place_visit_log for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.place_visit_log from anon, authenticated;
grant select on public.place_visit_log to authenticated;
grant all on public.place_visit_log to service_role;
insert into public.place_visit_log (user_id, place_type, place_id, visited_at)
  select user_id, place_type, place_id, last_visited_at from public.place_visits
  where not exists (select 1 from public.place_visit_log);

create or replace function public.record_place_visit(p_user uuid, p_event_id text, p_business_id text, p_source text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_type text; v_id text; v_name text; v_city text; v_lat double precision; v_lon double precision;
  ev record; b record; prev timestamptz;
begin
  if p_user is null then return; end if;
  if p_business_id is not null then
    select id, name, city, lat, lon into b from businesses where id = p_business_id and lat is not null and lon is not null;
    if found then v_type := 'business'; v_id := b.id; v_name := b.name; v_city := b.city; v_lat := b.lat; v_lon := b.lon; end if;
  elsif p_event_id is not null then
    select id, name, venue_name, venue_city, venue_lat, venue_lon, venue_id into ev from events where id = p_event_id;
    if not found or ev.venue_lat is null or ev.venue_lon is null then return; end if;
    if length(trim(coalesce(ev.venue_name, ''))) >= 6 then
      select id, name, city, lat, lon into b from businesses
       where is_active and lat is not null and lon is not null
         and lower(trim(name)) = lower(trim(ev.venue_name))
         and abs(lat - ev.venue_lat) < 0.2 and abs(lon - ev.venue_lon) < 0.2
       limit 1;
      if found then v_type := 'business'; v_id := b.id; v_name := b.name; v_city := b.city; v_lat := b.lat; v_lon := b.lon; end if;
    end if;
    if v_type is null then
      v_lat := ev.venue_lat; v_lon := ev.venue_lon; v_city := ev.venue_city;
      if ev.venue_id is not null then v_type := 'venue'; v_id := ev.venue_id::text; v_name := coalesce(ev.venue_name, ev.name);
      else v_type := 'event'; v_id := ev.id; v_name := coalesce(ev.venue_name, ev.name); end if;
    end if;
  end if;
  if v_type is null or v_lat not between -35 and -22 or v_lon not between 16 and 33 then return; end if;
  select last_visited_at into prev from place_visits where user_id = p_user and place_type = v_type and place_id = v_id;
  insert into place_visits (user_id, place_type, place_id, name, city, lat, lon, source)
  values (p_user, v_type, v_id, left(v_name, 120), v_city, v_lat, v_lon, p_source)
  on conflict (user_id, place_type, place_id) do update set
    visits = place_visits.visits + case when place_visits.last_visited_at < now() - interval '6 hours' then 1 else 0 end,
    last_visited_at = now(), name = excluded.name, city = excluded.city, lat = excluded.lat, lon = excluded.lon;
  if prev is null or prev < now() - interval '6 hours' then
    insert into place_visit_log (user_id, place_type, place_id) values (p_user, v_type, v_id);
  end if;
end $$;
revoke execute on function public.record_place_visit(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.record_place_visit(uuid, text, text, text) to service_role;

drop policy if exists missions_read on public.missions;
create policy missions_read on public.missions for select using (
  (is_active and (business_id is null or exists (select 1 from businesses b where b.id = business_id and b.is_active)))
  or exists (select 1 from businesses b where b.id = business_id and b.owner_id = (select auth.uid())));

alter table public.missions drop constraint if exists missions_ends_after_start;
alter table public.missions add constraint missions_ends_after_start check (ends_at is null or ends_at > starts_at);

create or replace function public.trg_missions_cap() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.business_id is not null and new.is_active and
     (select count(*) from missions where business_id = new.business_id and is_active and id <> new.id) >= 5 then
    raise exception 'MISSION_LIMIT: a business can run up to 5 missions at a time' using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke execute on function public.trg_missions_cap() from public, anon, authenticated;
drop trigger if exists trg_missions_cap on public.missions;
create trigger trg_missions_cap before insert or update of is_active on public.missions
  for each row execute function public.trg_missions_cap();

create or replace function public.mission_progress(p_mission uuid) returns integer
language plpgsql stable security definer set search_path = public as $$
declare m record; uid uuid := (select auth.uid()); n integer;
begin
  if uid is null then return 0; end if;
  select * into m from missions where id = p_mission;
  if not found then return 0; end if;
  if m.business_id is not null then
    select count(*) into n from place_visit_log
     where user_id = uid and place_type = 'business' and place_id = m.business_id and visited_at >= m.starts_at;
  else
    select count(*) into n from mission_places mp join place_visits v
      on v.user_id = uid and v.place_type = mp.place_type and v.place_id = mp.place_id
     where mp.mission_id = p_mission and v.last_visited_at >= m.starts_at;
  end if;
  return n;
end $$;
revoke execute on function public.mission_progress(uuid) from public, anon;
grant execute on function public.mission_progress(uuid) to authenticated;

create or replace function public.claim_mission(p_mission uuid) returns text
language plpgsql security definer set search_path = public as $$
declare m record; uid uuid := (select auth.uid()); c text; taken integer;
begin
  if uid is null then raise exception 'NOT_SIGNED_IN' using errcode = '42501'; end if;
  select code into c from mission_claims where mission_id = p_mission and user_id = uid;
  if found then return c; end if;
  select * into m from missions mi where mi.id = p_mission and mi.is_active and mi.starts_at <= now() and (mi.ends_at is null or mi.ends_at > now())
    and (mi.business_id is null or exists (select 1 from businesses b where b.id = mi.business_id and b.is_active))
    for update of mi;
  if not found then raise exception 'MISSION_CLOSED' using errcode = 'P0001'; end if;
  if mission_progress(p_mission) < m.target_count then raise exception 'NOT_DONE_YET' using errcode = 'P0001'; end if;
  if m.max_claims is not null then
    select count(*) into taken from mission_claims where mission_id = p_mission;
    if taken >= m.max_claims then raise exception 'ALL_CLAIMED' using errcode = 'P0001'; end if;
  end if;
  loop
    c := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
    begin
      insert into mission_claims (mission_id, user_id, code) values (p_mission, uid, c);
      return c;
    exception when unique_violation then
      select code into c from mission_claims where mission_id = p_mission and user_id = uid;
      if found then return c; end if;
    end;
  end loop;
end $$;
revoke execute on function public.claim_mission(uuid) from public, anon;
grant execute on function public.claim_mission(uuid) to authenticated;
