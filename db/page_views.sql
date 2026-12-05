-- Admin Visitors tab (5 Dec 2026): in-house page-view counts, no paid service.
-- One row per page load from POST /api/track: a random per-device id (localStorage 'pf_vid', not linked
-- to any account), the page, the referring website's host name and phone/desktop. No IP address.
-- Rows older than 90 days are deleted daily by lib/retention.js. Service role only (RLS on, no policies).
create table if not exists public.page_views (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  day date not null default ((now() at time zone 'Africa/Johannesburg')::date),
  visitor text not null check (visitor ~ '^[a-f0-9]{32}$'),
  path text not null check (length(path) <= 80),
  ref text check (ref is null or length(ref) <= 80),
  device text not null check (device in ('phone', 'desktop', 'other'))
);
create index if not exists page_views_day on public.page_views (day);
alter table public.page_views enable row level security;
revoke all on public.page_views from anon, authenticated;
grant select, insert, delete on public.page_views to service_role;

-- Stats for GET /api/admin/visitors (the API checks role = 'admin' first). Days are SA dates.
create or replace function public.admin_visitor_stats(p_days int)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  n int := least(greatest(coalesce(p_days, 30), 1), 90);
  today date := (now() at time zone 'Africa/Johannesburg')::date;
  since date := today - (n - 1);
begin
  return jsonb_build_object(
    'today', (select jsonb_build_object('views', count(*), 'visitors', count(distinct visitor))
                from page_views where day = today),
    'days', (select coalesce(jsonb_agg(jsonb_build_object('day', d.day, 'views', coalesce(v.views, 0),
                                       'visitors', coalesce(v.visitors, 0)) order by d.day), '[]'::jsonb)
               from (select g::date as day from generate_series(since::timestamp, today::timestamp, interval '1 day') g) d
               left join (select day, count(*) as views, count(distinct visitor) as visitors
                            from page_views where day >= since group by day) v on v.day = d.day),
    'top_pages', (select coalesce(jsonb_agg(jsonb_build_object('path', t.path, 'views', t.views) order by t.views desc, t.path), '[]'::jsonb)
                    from (select path, count(*) as views from page_views where day >= since
                           group by path order by views desc, path limit 10) t),
    'top_refs', (select coalesce(jsonb_agg(jsonb_build_object('ref', t.ref, 'views', t.views) order by t.views desc, t.ref), '[]'::jsonb)
                   from (select ref, count(*) as views from page_views where day >= since and ref is not null
                          group by ref order by views desc, ref limit 10) t),
    'devices', (select jsonb_build_object(
                  'phone',   count(distinct visitor) filter (where device = 'phone'),
                  'desktop', count(distinct visitor) filter (where device = 'desktop'),
                  'other',   count(distinct visitor) filter (where device = 'other'))
                from page_views where day >= since),
    'total', (select jsonb_build_object('views', count(*), 'visitors', count(distinct visitor))
                from page_views where day >= since)
  );
end;
$$;
revoke execute on function public.admin_visitor_stats(int) from public, anon, authenticated;
grant execute on function public.admin_visitor_stats(int) to service_role;
