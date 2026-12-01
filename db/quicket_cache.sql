-- Quicket events cache for the quicket-proxy edge function (1 Dec 2026). One row (key 'all')
-- holds the normalised upcoming events; only the service role reads or writes it.
create table if not exists public.quicket_cache (
  key text primary key,
  events jsonb not null default '[]'::jsonb,
  fetched_at timestamptz not null default now()
);
alter table public.quicket_cache enable row level security;
revoke all on public.quicket_cache from anon, authenticated;
grant all on public.quicket_cache to service_role;
