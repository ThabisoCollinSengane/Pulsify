-- Explored-map visits at Quicket events (11 Dec 2026).
-- Quicket events (qkt_<n>) are not rows in `events`, so record_place_visit() can't find them.
-- The API checks the fan is within 150 m (300 m until 16 Dec 2026) of the event's pin (from quicket_cache) and passes
-- the pin here. Same place identity rule as record_place_visit: a listed business with the
-- venue's name nearby wins, else the Quicket event itself (place_type 'event').
-- Service role only.

create or replace function public.record_quicket_visit(
  p_user uuid, p_id text, p_name text, p_venue text, p_city text,
  p_lat double precision, p_lon double precision, p_source text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_type text; v_id text; v_name text; v_city text; v_lat double precision; v_lon double precision;
  b record; prev timestamptz;
begin
  if p_user is null or p_id !~ '^qkt_[0-9]{1,15}$' or p_lat is null or p_lon is null then return; end if;
  if length(trim(coalesce(p_venue, ''))) >= 6 then
    select id, name, city, lat, lon into b from businesses
     where is_active and lat is not null and lon is not null
       and lower(trim(name)) = lower(trim(p_venue))
       and abs(lat - p_lat) < 0.2 and abs(lon - p_lon) < 0.2
     limit 1;
    if found then v_type := 'business'; v_id := b.id; v_name := b.name; v_city := b.city; v_lat := b.lat; v_lon := b.lon; end if;
  end if;
  if v_type is null then
    v_type := 'event'; v_id := p_id; v_name := coalesce(nullif(trim(p_venue), ''), p_name);
    v_city := p_city; v_lat := p_lat; v_lon := p_lon;
  end if;
  if v_lat not between -35 and -22 or v_lon not between 16 and 33 then return; end if;
  select last_visited_at into prev from place_visits where user_id = p_user and place_type = v_type and place_id = v_id;
  insert into place_visits (user_id, place_type, place_id, name, city, lat, lon, source)
  values (p_user, v_type, v_id, left(v_name, 120), left(v_city, 80), v_lat, v_lon, p_source)
  on conflict (user_id, place_type, place_id) do update set
    visits = place_visits.visits + case when place_visits.last_visited_at < now() - interval '6 hours' then 1 else 0 end,
    last_visited_at = now(), name = excluded.name, city = excluded.city, lat = excluded.lat, lon = excluded.lon;
  if prev is null or prev < now() - interval '6 hours' then
    insert into place_visit_log (user_id, place_type, place_id) values (p_user, v_type, v_id);
  end if;
end $$;

revoke all on function public.record_quicket_visit(uuid, text, text, text, text, double precision, double precision, text) from public, anon, authenticated;
grant execute on function public.record_quicket_visit(uuid, text, text, text, text, double precision, double precision, text) to service_role;

-- Undo:
-- drop function if exists public.record_quicket_visit(uuid, text, text, text, text, double precision, double precision, text);
