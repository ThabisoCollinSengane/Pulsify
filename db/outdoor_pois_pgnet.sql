-- Map Outdoors layer (1 Dec 2026): Overpass (OpenStreetMap) answers requests from the database
-- (pg_net) but returns 406 to Supabase edge functions, so the weekly import runs in SQL.
--   start_osm_import()  sends the Overpass request (pg_net is async) and remembers its id
--   finish_osm_import() reads the response; on 200 upserts public.pois, otherwise retries
-- pg_cron: start Monday 03:17 UTC, finish every 10 min Monday 03:00-05:59 (no-op when idle).
-- Data (c) OpenStreetMap contributors, ODbL; the map card credits it.
create extension if not exists pg_net;
create extension if not exists pg_cron;

create table if not exists public.osm_import_state (
  id boolean primary key default true check (id),
  request_id bigint,
  attempts int not null default 0,
  started_at timestamptz,
  last_result text
);
alter table public.osm_import_state enable row level security;
revoke all on public.osm_import_state from anon, authenticated;

create or replace function public.start_osm_import()
returns bigint language plpgsql security definer set search_path = public, extensions as $$
declare
  q text := '[out:json][timeout:90];('
    || 'nwr["natural"="beach"]["name"](-31.1,30.1,-29.2,31.5);'
    || 'nwr["natural"="beach"]["name"](-34.4,18.3,-33.6,18.9);'
    || 'nwr["tourism"="viewpoint"]["name"](-30.1,30.7,-29.6,31.2);'
    || 'nwr["tourism"="viewpoint"]["name"](-34.4,18.3,-33.6,18.9);'
    || 'nwr["tourism"="viewpoint"]["name"](-26.4,27.8,-25.6,28.4);'
    || 'nwr["leisure"="park"]["name"]["wikidata"](-30.1,30.7,-29.6,31.2);'
    || 'nwr["leisure"="park"]["name"]["wikidata"](-34.4,18.3,-33.6,18.9);'
    || 'nwr["leisure"="park"]["name"]["wikidata"](-26.4,27.8,-25.6,28.4);'
    || 'nwr["leisure"="nature_reserve"]["name"](-30.1,30.7,-29.6,31.2);'
    || 'nwr["leisure"="nature_reserve"]["name"](-34.4,18.3,-33.6,18.9);'
    || 'nwr["leisure"="nature_reserve"]["name"](-26.4,27.8,-25.6,28.4);'
    || ');out center tags;';
  rid bigint;
begin
  rid := net.http_get(
    url := 'https://overpass-api.de/api/interpreter',
    params := jsonb_build_object('data', q),
    timeout_milliseconds := 120000);
  insert into osm_import_state (id, request_id, attempts, started_at)
  values (true, rid, 1, now())
  on conflict (id) do update set request_id = rid, started_at = now(),
    attempts = case when osm_import_state.request_id is null then 1 else osm_import_state.attempts + 1 end;
  return rid;
end $$;

create or replace function public.finish_osm_import()
returns text language plpgsql security definer set search_path = public, extensions as $$
declare
  st osm_import_state;
  resp record;
  n int;
begin
  select * into st from osm_import_state where id;
  if st.request_id is null then return 'idle'; end if;
  select status_code, timed_out, content into resp from net._http_response where id = st.request_id;
  if not found then return 'waiting'; end if;

  if resp.status_code is distinct from 200 then
    if st.attempts < 5 then
      perform start_osm_import();
      update osm_import_state set last_result = 'retry after ' || coalesce(resp.status_code::text, 'timeout') where id;
      return 'retrying';
    end if;
    update osm_import_state set request_id = null, last_result = 'gave up: ' || coalesce(resp.status_code::text, 'timeout') where id;
    return 'gave up';
  end if;

  with els as (
    select e, coalesce((e->>'lat')::float8, (e->'center'->>'lat')::float8) lat,
              coalesce((e->>'lon')::float8, (e->'center'->>'lon')::float8) lon
    from jsonb_array_elements(resp.content::jsonb -> 'elements') e
  ), rows as (
    select distinct on (osm_id) * from (
      select (e->>'type') || '/' || (e->>'id') osm_id,
             left(e->'tags'->>'name', 120) name,
             case when e->'tags'->>'natural' = 'beach' then 'beach'
                  when e->'tags'->>'tourism' = 'viewpoint' then 'viewpoint' else 'park' end category,
             lat, lon, e->'tags'->>'addr:city' city,
             case when lat between -31.1 and -29.2 and lon between 30.1 and 31.5 then 'KZN'
                  when lat between -34.4 and -33.6 and lon between 18.3 and 18.9 then 'WC'
                  when lat between -26.4 and -25.6 and lon between 27.8 and 28.4 then 'GP' end province
      from els
      where e->'tags'->>'name' is not null and lat between -35 and -22 and lon between 16 and 33
    ) s
  )
  insert into pois (osm_id, name, category, lat, lon, city, province, source, refreshed_at)
  select osm_id, name, category, lat, lon, city, province, 'osm', now() from rows
  on conflict (osm_id) do update set name = excluded.name, category = excluded.category,
    lat = excluded.lat, lon = excluded.lon, city = excluded.city, province = excluded.province,
    refreshed_at = excluded.refreshed_at;   -- is_active left alone so a hidden spot stays hidden
  get diagnostics n = row_count;
  update osm_import_state set request_id = null, last_result = 'imported ' || n where id;
  return 'imported ' || n;
end $$;

revoke all on function public.start_osm_import() from public, anon, authenticated;
revoke all on function public.finish_osm_import() from public, anon, authenticated;

select cron.unschedule('outdoor-pois-weekly') where exists (select 1 from cron.job where jobname = 'outdoor-pois-weekly');
select cron.unschedule('osm-import-start') where exists (select 1 from cron.job where jobname = 'osm-import-start');
select cron.unschedule('osm-import-finish') where exists (select 1 from cron.job where jobname = 'osm-import-finish');
select cron.schedule('osm-import-start', '17 3 * * 1', 'select public.start_osm_import()');
select cron.schedule('osm-import-finish', '*/10 3-5 * * 1', 'select public.finish_osm_import()');
