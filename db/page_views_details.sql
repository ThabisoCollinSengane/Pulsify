-- Admin Visitors tab, more detail (5 Dec 2026). Still anonymous: the same random per-device id, no account,
-- no IP address, no raw user agent. POST /api/track now also stores the operating system and browser name
-- (worked out from the user agent, which is then thrown away), the city/region of the connection (Vercel's
-- geo headers), the screen size, and in-app steps (action + target, e.g. 'open_event' + an event id; searches
-- never store the words typed). Page views are the rows with action null. 90-day purge unchanged (lib/retention.js).
alter table public.page_views
  add column if not exists os text check (os is null or os in ('Android','iOS','Windows','macOS','Linux','ChromeOS','HarmonyOS','Other')),
  add column if not exists browser text check (browser is null or browser in ('Chrome','Safari','Samsung','Huawei','Firefox','Edge','Opera','Other')),
  add column if not exists area text check (area is null or length(area) between 1 and 60),
  add column if not exists screen text check (screen is null or screen ~ '^[0-9]{3,4}x[0-9]{3,4}$'),
  add column if not exists action text check (action is null or action in
    ('tab','open_event','open_place','search','lumi','rsvp','share','signup_click','like','save','follow','post')),
  add column if not exists target text check (target is null or target ~ '^[A-Za-z0-9_.:-]{1,80}$');
create index if not exists page_views_visitor_at on public.page_views (visitor, created_at);

-- Stats for GET /api/admin/visitors (the API checks role = 'admin' first). Days are SA dates.
-- views = page loads (action null); actions = in-app steps. Phones/browsers/areas count visitors.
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
    'today', (select jsonb_build_object('views', count(*) filter (where action is null),
                                        'visitors', count(distinct visitor),
                                        'actions', count(*) filter (where action is not null))
                from page_views where day = today),
    'days', (select coalesce(jsonb_agg(jsonb_build_object('day', d.day, 'views', coalesce(v.views, 0),
                                       'visitors', coalesce(v.visitors, 0)) order by d.day), '[]'::jsonb)
               from (select g::date as day from generate_series(since::timestamp, today::timestamp, interval '1 day') g) d
               left join (select day, count(*) filter (where action is null) as views, count(distinct visitor) as visitors
                            from page_views where day >= since group by day) v on v.day = d.day),
    'top_pages', (select coalesce(jsonb_agg(jsonb_build_object('path', t.path, 'views', t.views) order by t.views desc, t.path), '[]'::jsonb)
                    from (select path, count(*) as views from page_views where day >= since and action is null
                           group by path order by views desc, path limit 10) t),
    'top_refs', (select coalesce(jsonb_agg(jsonb_build_object('ref', t.ref, 'views', t.views) order by t.views desc, t.ref), '[]'::jsonb)
                   from (select ref, count(*) as views from page_views where day >= since and action is null and ref is not null
                          group by ref order by views desc, ref limit 10) t),
    'devices', (select jsonb_build_object(
                  'phone',   count(distinct visitor) filter (where device = 'phone'),
                  'desktop', count(distinct visitor) filter (where device = 'desktop'),
                  'other',   count(distinct visitor) filter (where device = 'other'))
                from page_views where day >= since),
    'os', (select coalesce(jsonb_agg(jsonb_build_object('os', t.os, 'visitors', t.visitors) order by t.visitors desc, t.os), '[]'::jsonb)
             from (select os, count(distinct visitor) as visitors from page_views where day >= since and os is not null
                    group by os order by visitors desc, os limit 10) t),
    'browsers', (select coalesce(jsonb_agg(jsonb_build_object('browser', t.browser, 'visitors', t.visitors) order by t.visitors desc, t.browser), '[]'::jsonb)
                   from (select browser, count(distinct visitor) as visitors from page_views where day >= since and browser is not null
                          group by browser order by visitors desc, browser limit 10) t),
    'areas', (select coalesce(jsonb_agg(jsonb_build_object('area', t.area, 'visitors', t.visitors) order by t.visitors desc, t.area), '[]'::jsonb)
                from (select area, count(distinct visitor) as visitors from page_views where day >= since and area is not null
                       group by area order by visitors desc, area limit 10) t),
    'total', (select jsonb_build_object('views', count(*) filter (where action is null),
                                        'visitors', count(distinct visitor),
                                        'actions', count(*) filter (where action is not null))
                from page_views where day >= since)
  );
end;
$$;
revoke execute on function public.admin_visitor_stats(int) from public, anon, authenticated;
grant execute on function public.admin_visitor_stats(int) to service_role;

-- Latest visitors (newest activity first), for the Recent visitors list. Device details come from the
-- visitor's latest row that has them; ref = the first site they came from; paths = first/last page view.
create or replace function public.admin_recent_visitors(p_limit int)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with v as (
    select visitor, min(created_at) as first_seen, max(created_at) as last_seen,
           count(*) filter (where action is null) as views, count(*) filter (where action is not null) as actions
      from page_views
     group by visitor
     order by max(created_at) desc
     limit least(greatest(coalesce(p_limit, 50), 1), 200)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'visitor', v.visitor, 'first_seen', v.first_seen, 'last_seen', v.last_seen,
           'views', v.views, 'actions', v.actions,
           'device', d.device, 'os', d.os, 'browser', d.browser, 'area', d.area, 'screen', d.screen,
           'ref', r.ref, 'first_path', fp.path, 'last_path', lp.path) order by v.last_seen desc), '[]'::jsonb)
    from v
    left join lateral (select device, os, browser, area, screen from page_views p where p.visitor = v.visitor
                        order by (p.os is null), p.created_at desc limit 1) d on true
    left join lateral (select ref from page_views p where p.visitor = v.visitor and p.ref is not null
                        order by p.created_at limit 1) r on true
    left join lateral (select path from page_views p where p.visitor = v.visitor and p.action is null
                        order by p.created_at limit 1) fp on true
    left join lateral (select path from page_views p where p.visitor = v.visitor and p.action is null
                        order by p.created_at desc limit 1) lp on true;
$$;
revoke execute on function public.admin_recent_visitors(int) from public, anon, authenticated;
grant execute on function public.admin_recent_visitors(int) to service_role;

-- One visitor's steps, oldest first (their latest 200 rows). target_name = the event or place name when
-- the target is one (Quicket events have no events row, so they show the id).
create or replace function public.admin_visitor_journey(p_visitor text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'at', t.created_at, 'path', t.path, 'action', t.action, 'target', t.target, 'ref', t.ref,
           'target_name', coalesce(e.name, b.name)) order by t.created_at, t.id), '[]'::jsonb)
    from (select id, created_at, path, action, target, ref from page_views
           where visitor = p_visitor and p_visitor ~ '^[a-f0-9]{32}$'
           order by created_at desc, id desc limit 200) t
    left join events e on t.action in ('open_event', 'lumi', 'rsvp', 'like', 'save') and e.id = t.target
    left join businesses b on t.action in ('open_place', 'like', 'save') and b.id::text = t.target;
$$;
revoke execute on function public.admin_visitor_journey(text) from public, anon, authenticated;
grant execute on function public.admin_visitor_journey(text) to service_role;
