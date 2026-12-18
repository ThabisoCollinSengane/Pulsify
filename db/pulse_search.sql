-- Smarter search (18 Dec 2026): one call ranks upcoming Pulsefy events, the stored Quicket list and places.
-- The API (GET /events/search, lib/query.js) turns the typed words into groups of alternatives
-- ([["amapiano","ama piano"],["umhlanga"]]); every group must match (one may miss when there are 3+),
-- as a whole word (up to 3 letters), a word start, inside a word (4+ letters) or one/two letters off (5+ / 8+ letters).
-- Service role only: the API calls it; nothing here is reachable from the browser.

create extension if not exists fuzzystrmatch with schema extensions;

create or replace function public._ps_norm(t text) returns text
language sql immutable set search_path = public as $$
  select btrim(regexp_replace(translate(lower(coalesce(t, '')),
    'àáâäãåèéêëìíîïòóôöõùúûüýçñ', 'aaaaaaeeeeiiiiooooouuuuycn'), '[^a-z0-9]+', ' ', 'g'))
$$;

-- How well one group of alternatives matches a normalised text: 1 word start, 0.8 inside a word, 0.6 near-spelling, 0 no.
create or replace function public._ps_hit(hay text, alts text[]) returns real
language sql immutable set search_path = public, extensions as $$
  select coalesce(max(case
    when length(a) <= 3 then case when position(' ' || a || ' ' in ' ' || hay || ' ') > 0 then 1.0 else 0 end   -- short words: whole word only ("bar" not "barbara")
    when position(' ' || a in ' ' || hay) > 0 then 1.0
    when length(a) >= 4 and position(a in hay) > 0 then 0.8
    when length(a) >= 5 and position(' ' in a) = 0 and exists (
      select 1 from unnest(string_to_array(hay, ' ')) w
      where length(w) between length(a) - 2 and length(a) + 2
        and extensions.levenshtein_less_equal(a, w, case when length(a) >= 8 then 2 else 1 end) <= case when length(a) >= 8 then 2 else 1 end)
    then 0.6 else 0 end), 0)::real
  from unnest(alts) a where a <> ''
$$;

create or replace function public.pulse_search(
  p_groups jsonb,                                  -- [["jazz"],["umhlanga"]]
  p_lat float8 default null, p_lon float8 default null, p_km float8 default null,   -- typed city: a filter
  p_city_names text[] default null,                -- that city's towns, for events without a pin
  p_province text default null,
  p_from date default null, p_to date default null,
  p_free boolean default false,
  p_near_lat float8 default null, p_near_lon float8 default null, p_near_km float8 default null,   -- chosen feed city: ranks higher only
  p_limit int default 40)
returns jsonb
language sql stable set search_path = public, extensions as $$
with
g as (
  select array(select public._ps_norm(x) from jsonb_array_elements_text(grp) x) alts
  from jsonb_array_elements(coalesce(p_groups, '[]'::jsonb)) grp
),
ng as (select count(*)::int n from g),
today as (select (now() at time zone 'Africa/Johannesburg')::date d),
ev as (
  select 'db'::text src, e.date_local::date d, e.venue_lat::float8 lat, e.venue_lon::float8 lon, e.venue_city city, e.venue_province prov,
    e.is_free free,
    jsonb_build_object('id', e.id, 'name', e.name, 'venue_name', e.venue_name, 'venue_city', e.venue_city, 'venue_province', e.venue_province,
      'venue_lat', e.venue_lat, 'venue_lon', e.venue_lon, 'date_local', e.date_local, 'time_local', e.time_local, 'genre', e.genre,
      'image_url', e.image_url, 'is_free', e.is_free, 'price_min', e.price_min, 'hype_score', e.hype_score, 'like_count', e.like_count,
      'comment_count', e.comment_count, 'is_frontline', e.is_frontline, 'frontline_rank', e.frontline_rank, 'source', e.source,
      'organiser_name', e.organiser_name, 'external_url', e.external_url) j,
    public._ps_norm(e.name) nh,
    public._ps_norm(concat_ws(' ', e.venue_name, e.venue_city, e.venue_province, e.organiser_name, e.genre, e.subgenre,
      (select string_agg(coalesce(l->>'name', l #>> '{}'), ' ') from jsonb_array_elements(case when jsonb_typeof(e.lineup) = 'array' then e.lineup else '[]' end) l))) rh,
    public._ps_norm(left(e.description, 500)) dh,
    coalesce(e.hype_score, 0) hype
  from events e, today
  where e.is_active and e.approved and e.date_local >= today.d
  union all
  select 'quicket', (q->>'date_local')::date, (q->>'venue_lat')::float8, (q->>'venue_lon')::float8, q->>'venue_city', q->>'province',
    (q->>'is_free')::boolean, q,
    public._ps_norm(q->>'name'),
    public._ps_norm(concat_ws(' ', q->>'venue_name', q->>'venue_city', q->>'province', q->>'organiser_name',
      (select string_agg(t, ' ') from jsonb_array_elements_text(coalesce(q->'tags', '[]')) t))),
    '', 0
  from quicket_cache c, jsonb_array_elements(c.events) q, today
  where c.key = 'all' and (q->>'date_local') >= today.d::text
),
filtered as (
  select ev.* from ev, today
  where ev.d between coalesce(p_from, today.d) and coalesce(p_to, '9999-12-31'::date)
    and (not coalesce(p_free, false) or ev.free)
    and (p_lat is null
      or (ev.lat is not null and sqrt(power((ev.lat - p_lat) * 111, 2) + power((ev.lon - p_lon) * 111 * cos(radians(p_lat)), 2)) <= p_km)
      or (ev.lat is null and lower(coalesce(ev.city, '')) like any (select '%' || n || '%' from unnest(coalesce(p_city_names, '{}')) n)))
    and (p_province is null or lower(coalesce(ev.prov, '')) = lower(p_province))
),
scored as (
  select f.*, s.total, s.misses from filtered f
  cross join lateral (
    select coalesce(sum(x), 0) total, count(*) filter (where x = 0) misses
    from (select greatest(3 * public._ps_hit(f.nh, g.alts), 1.5 * public._ps_hit(f.rh, g.alts), 0.5 * public._ps_hit(f.dh, g.alts)) x from g) z
  ) s
),
ranked as (
  select sc.*,
    sc.total - sc.misses * 2
    + case when sc.src = 'db' then 0.3 else 0 end
    + case when p_near_lat is not null and sc.lat is not null
        and sqrt(power((sc.lat - p_near_lat) * 111, 2) + power((sc.lon - p_near_lon) * 111 * cos(radians(p_near_lat)), 2)) <= p_near_km then 1 else 0 end
    + 0.5 * (1 - least(sc.d - today.d, 60) / 60.0)
    + least(sc.hype, 100) / 400.0 score
  from scored sc, today, ng
  where sc.misses <= case when ng.n >= 3 then 1 else 0 end
),
pl as (
  select b.*,
    public._ps_norm(b.name) nh,
    public._ps_norm(concat_ws(' ', b.category, b.subcategory, b.suburb, b.city, b.province, b.tagline,
      (select string_agg(t, ' ') from jsonb_array_elements_text(case when jsonb_typeof(b.tags) = 'array' then b.tags else '[]' end) t))) rh
  from businesses b
  where b.is_active and b.merged_into is null and not coalesce(p_free, false) and (select n from ng) > 0
    and (p_lat is null or (b.lat is not null and sqrt(power((b.lat::float8 - p_lat) * 111, 2) + power((b.lon::float8 - p_lon) * 111 * cos(radians(p_lat)), 2)) <= p_km)
      or (b.lat is null and lower(coalesce(b.city, '')) like any (select '%' || n || '%' from unnest(coalesce(p_city_names, '{}')) n)))
    and (p_province is null or lower(coalesce(b.province, '')) = lower(p_province))
),
pl_scored as (
  select pl.*, s.total from pl
  cross join lateral (
    select coalesce(sum(x), 0) total, count(*) filter (where x = 0) misses
    from (select greatest(3 * public._ps_hit(pl.nh, g.alts), 1.5 * public._ps_hit(pl.rh, g.alts)) x from g) z
  ) s, ng
  where s.misses <= case when ng.n >= 3 then 1 else 0 end
)
select jsonb_build_object(
  'events', coalesce((select jsonb_agg(r.j || jsonb_build_object('_score', round(r.score::numeric, 2)) order by r.score desc, r.d)
    from (select * from ranked order by score desc, d limit greatest(1, least(coalesce(p_limit, 40), 80))) r), '[]'::jsonb),
  'places', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'category', p.category, 'suburb', p.suburb, 'city', p.city,
      'lat', p.lat, 'lon', p.lon, 'rating', p.rating, 'review_count', p.review_count, 'price_range', p.price_range,
      'cover_image_url', p.cover_image_url, 'is_frontline', p.is_frontline, 'frontline_rank', p.frontline_rank, 'is_verified', p.is_verified,
      'tagline', p.tagline) order by p.total desc, p.is_frontline desc, p.rating desc nulls last)
    from (select * from pl_scored order by total desc limit 6) p), '[]'::jsonb)
)
$$;

revoke all on function public._ps_norm(text) from public, anon, authenticated;
revoke all on function public._ps_hit(text, text[]) from public, anon, authenticated;
revoke all on function public.pulse_search(jsonb, float8, float8, float8, text[], text, date, date, boolean, float8, float8, float8, int) from public, anon, authenticated;
grant execute on function public._ps_norm(text) to service_role;
grant execute on function public._ps_hit(text, text[]) to service_role;
grant execute on function public.pulse_search(jsonb, float8, float8, float8, text[], text, date, date, boolean, float8, float8, float8, int) to service_role;
