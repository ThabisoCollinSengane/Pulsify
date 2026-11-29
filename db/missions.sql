-- Applied 29 Nov 2026 as migration `missions`.
-- Map missions. Business mission: business_id set, progress = your verified visits to that
-- business (place_visits.visits). Pulsefy mission: business_id null, places in mission_places,
-- progress = how many of them you visited since starts_at. Rewards are claimed server-side
-- (claim_mission re-checks progress) and redeemed by the business with a one-time code.
create table if not exists public.missions (
  id           uuid primary key default gen_random_uuid(),
  business_id  text references public.businesses(id) on delete cascade,
  title        text not null check (char_length(title) between 3 and 80),
  description  text check (char_length(description) <= 300),
  reward       text not null check (char_length(reward) between 3 and 120),
  target_count integer not null default 1 check (target_count between 1 and 20),
  starts_at    timestamptz not null default now(),
  ends_at      timestamptz,
  max_claims   integer check (max_claims > 0),
  is_active    boolean not null default true,
  created_at   timestamptz not null default now()
);
create index if not exists missions_business_idx on public.missions (business_id);

create table if not exists public.mission_places (
  mission_id uuid not null references public.missions(id) on delete cascade,
  place_type text not null check (place_type in ('business','venue','event')),
  place_id   text not null,
  name       text,
  lat        double precision not null check (lat between -35 and -22),
  lon        double precision not null check (lon between 16 and 33),
  primary key (mission_id, place_type, place_id)
);

create table if not exists public.mission_claims (
  mission_id  uuid not null references public.missions(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  code        text not null unique,
  claimed_at  timestamptz not null default now(),
  redeemed_at timestamptz,
  primary key (mission_id, user_id)
);

-- Is the signed-in user the owner of this mission's business?
create or replace function public.is_mission_owner(p_mission uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from missions m join businesses b on b.id = m.business_id
                 where m.id = p_mission and b.owner_id = (select auth.uid()));
$$;
revoke execute on function public.is_mission_owner(uuid) from public, anon;
grant execute on function public.is_mission_owner(uuid) to authenticated;

alter table public.missions enable row level security;
drop policy if exists missions_read on public.missions;
create policy missions_read on public.missions for select using (
  is_active or exists (select 1 from businesses b where b.id = business_id and b.owner_id = (select auth.uid())));
drop policy if exists missions_owner_insert on public.missions;
create policy missions_owner_insert on public.missions for insert to authenticated with check (
  business_id is not null and exists (select 1 from businesses b where b.id = business_id and b.owner_id = (select auth.uid())));
drop policy if exists missions_owner_update on public.missions;
create policy missions_owner_update on public.missions for update to authenticated
  using (exists (select 1 from businesses b where b.id = business_id and b.owner_id = (select auth.uid())))
  with check (exists (select 1 from businesses b where b.id = business_id and b.owner_id = (select auth.uid())));
revoke all on public.missions from anon, authenticated;
grant select on public.missions to anon, authenticated;
grant insert (business_id, title, description, reward, target_count, ends_at, max_claims) on public.missions to authenticated;
grant update (title, description, reward, target_count, ends_at, max_claims, is_active) on public.missions to authenticated;
grant all on public.missions to service_role;

alter table public.mission_places enable row level security;
drop policy if exists mission_places_read on public.mission_places;
create policy mission_places_read on public.mission_places for select using (true);
revoke all on public.mission_places from anon, authenticated;
grant select on public.mission_places to anon, authenticated;
grant all on public.mission_places to service_role;

alter table public.mission_claims enable row level security;
drop policy if exists mission_claims_read on public.mission_claims;
create policy mission_claims_read on public.mission_claims for select to authenticated
  using (user_id = (select auth.uid()) or public.is_mission_owner(mission_id));
drop policy if exists mission_claims_redeem on public.mission_claims;
create policy mission_claims_redeem on public.mission_claims for update to authenticated
  using (redeemed_at is null and public.is_mission_owner(mission_id))
  with check (public.is_mission_owner(mission_id));
revoke all on public.mission_claims from anon, authenticated;
grant select on public.mission_claims to authenticated;
grant update (redeemed_at) on public.mission_claims to authenticated;
grant all on public.mission_claims to service_role;

-- Progress of the signed-in user on a mission (0 when signed out).
create or replace function public.mission_progress(p_mission uuid) returns integer
language plpgsql stable security definer set search_path = public as $$
declare m record; uid uuid := (select auth.uid()); n integer;
begin
  if uid is null then return 0; end if;
  select * into m from missions where id = p_mission;
  if not found then return 0; end if;
  if m.business_id is not null then
    select coalesce(max(visits), 0) into n from place_visits
     where user_id = uid and place_type = 'business' and place_id = m.business_id;
  else
    select count(*) into n from mission_places mp join place_visits v
      on v.user_id = uid and v.place_type = mp.place_type and v.place_id = mp.place_id
     where mp.mission_id = p_mission and v.last_visited_at >= m.starts_at;
  end if;
  return n;
end $$;
revoke execute on function public.mission_progress(uuid) from public, anon;
grant execute on function public.mission_progress(uuid) to authenticated;

-- Claim a finished mission → one-time reward code (returns the existing code if already claimed).
create or replace function public.claim_mission(p_mission uuid) returns text
language plpgsql security definer set search_path = public as $$
declare m record; uid uuid := (select auth.uid()); c text; taken integer;
begin
  if uid is null then raise exception 'NOT_SIGNED_IN' using errcode = '42501'; end if;
  select code into c from mission_claims where mission_id = p_mission and user_id = uid;
  if found then return c; end if;
  select * into m from missions where id = p_mission and is_active and starts_at <= now() and (ends_at is null or ends_at > now());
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
      if found then return c; end if;   -- double tap: the first insert won
    end;
  end loop;
end $$;
revoke execute on function public.claim_mission(uuid) from public, anon;
grant execute on function public.claim_mission(uuid) to authenticated;
