-- Weather at events (11 Dec 2026): MET Norway forecasts kept per ~1 km point for 3 hours
-- (their terms ask for at least 3 hours of caching outside the Nordics).
-- Written and read only by the API (service role). No client access.
create table if not exists public.weather_cache (
  key        text primary key,              -- "lat,lon" rounded to 2 decimals
  series     jsonb not null,                -- [{t, temp, sym, rain}]
  fetched_at timestamptz not null default now()
);
alter table public.weather_cache enable row level security;
revoke all on public.weather_cache from anon, authenticated;
grant select, insert, update, delete on public.weather_cache to service_role;
