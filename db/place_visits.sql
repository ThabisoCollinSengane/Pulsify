-- Applied 29 Nov 2026 as migration `place_visits`.
-- Explored map: places a user has provably been to (ticket scanned at the door, a photo
-- post that passed the 150 m check, or a GPS check-in at the place). Stores the PLACE's
-- pin only — never the user's own coordinates. Private: a user reads only their own rows.
create table if not exists public.place_visits (
  user_id          uuid not null references public.profiles(id) on delete cascade,
  place_type       text not null check (place_type in ('business','venue','event')),
  place_id         text not null,
  name             text,
  city             text,
  lat              double precision not null check (lat between -35 and -22),
  lon              double precision not null check (lon between 16 and 33),
  source           text not null check (source in ('ticket','photo','checkin')),
  visits           integer not null default 1,
  first_visited_at timestamptz not null default now(),
  last_visited_at  timestamptz not null default now(),
  primary key (user_id, place_type, place_id)
);
create index if not exists place_visits_place_idx on public.place_visits (place_type, place_id);

alter table public.place_visits enable row level security;
drop policy if exists place_visits_own on public.place_visits;
create policy place_visits_own on public.place_visits for select to authenticated
  using (user_id = (select auth.uid()));
revoke all on public.place_visits from anon, authenticated;
grant select on public.place_visits to authenticated;
grant all on public.place_visits to service_role;

-- One place identity: a business id wins; an event at a listed business (same name, < ~20 km)
-- counts as that business; else the event's venue; else the event itself.
create or replace function public.record_place_visit(p_user uuid, p_event_id text, p_business_id text, p_source text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_type text; v_id text; v_name text; v_city text; v_lat double precision; v_lon double precision;
  ev record; b record;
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
  insert into place_visits (user_id, place_type, place_id, name, city, lat, lon, source)
  values (p_user, v_type, v_id, left(v_name, 120), v_city, v_lat, v_lon, p_source)
  on conflict (user_id, place_type, place_id) do update set
    visits = place_visits.visits + case when place_visits.last_visited_at < now() - interval '6 hours' then 1 else 0 end,
    last_visited_at = now(), name = excluded.name, lat = excluded.lat, lon = excluded.lon;
end $$;
revoke execute on function public.record_place_visit(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.record_place_visit(uuid, text, text, text) to service_role;

-- Ticket scanned at the door → visit. Never blocks the check-in itself.
create or replace function public.trg_visit_on_checkin() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.checked_in is true and coalesce(old.checked_in, false) is false and new.user_id is not null then
    begin perform record_place_visit(new.user_id, new.event_id, null, 'ticket');
    exception when others then raise warning 'place visit not recorded: %', sqlerrm; end;
  end if;
  return new;
end $$;
revoke execute on function public.trg_visit_on_checkin() from public, anon, authenticated;
drop trigger if exists trg_visit_on_checkin on public.bookings;
create trigger trg_visit_on_checkin after update of checked_in on public.bookings
  for each row execute function public.trg_visit_on_checkin();
