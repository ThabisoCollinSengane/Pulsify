-- "Get tickets" taps per event for the admin Visitors tab (12 Dec 2026). Proof of demand for organisers.
-- A tap = someone tapped a "Buy on Quicket →" / "Get tickets from the seller" link (home event page or
-- /e/:id). Same anonymous rows as other in-app steps: page_views.action = 'get_tickets', target = event id.
alter table public.page_views drop constraint if exists page_views_action_check;
alter table public.page_views add constraint page_views_action_check check (action is null or action in
  ('tab','open_event','open_place','search','lumi','share','signup_click','get_tickets'));

-- Same as db/page_views.sql + ticket_taps: the 20 events with the most taps in the period
-- (taps, distinct devices, name + date from events or the stored Quicket list).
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
    'ticket_taps', (select coalesce(jsonb_agg(jsonb_build_object('event', t.target, 'name', coalesce(e.name, q.name),
                                     'date', coalesce(e.date_local::text, q.date), 'taps', t.taps, 'people', t.people)
                                     order by t.taps desc, t.people desc, t.target), '[]'::jsonb)
                      from (select target, count(*) as taps, count(distinct visitor) as people from page_views
                             where day >= since and action = 'get_tickets' and target is not null
                             group by target order by taps desc, people desc, target limit 20) t
                      left join events e on e.id = t.target
                      left join lateral (select x->>'name' as name, x->>'date_local' as date
                                           from quicket_cache c, jsonb_array_elements(c.events) x
                                          where c.key = 'all' and t.target like 'qkt\_%' and x->>'id' = t.target
                                          limit 1) q on true),
    'total', (select jsonb_build_object('views', count(*) filter (where action is null),
                                        'visitors', count(distinct visitor),
                                        'actions', count(*) filter (where action is not null),
                                        'ticket_taps', count(*) filter (where action = 'get_tickets'))
                from page_views where day >= since)
  );
end;
$$;
revoke execute on function public.admin_visitor_stats(int) from public, anon, authenticated;
grant execute on function public.admin_visitor_stats(int) to service_role;

-- Visitor timeline: name the event on get_tickets steps too.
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
    left join events e on t.action in ('open_event', 'lumi', 'get_tickets') and e.id = t.target
    left join businesses b on t.action = 'open_place' and b.id::text = t.target;
$$;
revoke execute on function public.admin_visitor_journey(text) from public, anon, authenticated;
grant execute on function public.admin_visitor_journey(text) to service_role;
