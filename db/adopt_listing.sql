-- Hand a Pulsefy-made listing over to its real owner (3 Dec 2026)
-- The business dashboard, RLS and API all key a business on businesses.id = owner id.
-- So an approved claim does not repoint the listing: its public facts and everything
-- that points at it move into the owner's own row (id = owner id), and the old listing
-- is retired with merged_into = owner id (old /?bid= links follow it).
-- Called only by the admin API (PATCH /admin/claims/:id, service role).

alter table public.businesses add column if not exists merged_into text;
alter table public.profile_claims add column if not exists user_id uuid references public.profiles(id) on delete set null;
alter table public.profile_claims add column if not exists linked_at timestamptz;

create or replace function public.adopt_listing(p_listing text, p_owner uuid)
returns text language plpgsql security definer set search_path = public as $$
declare
  l businesses;
  o text := p_owner::text;
begin
  if (select role from profiles where id = p_owner) is distinct from 'business' then
    raise exception 'NOT_BUSINESS_ACCOUNT';
  end if;
  select * into l from businesses where id = p_listing for update;
  if not found then raise exception 'LISTING_NOT_FOUND'; end if;
  if l.owner_id is not null or l.merged_into is not null then raise exception 'ALREADY_CLAIMED'; end if;

  -- the slug is unique: free it on the old listing before the owner's row takes it
  update businesses set slug = null where id = p_listing;

  if exists (select 1 from businesses where id = o) then
    -- the listing's name; otherwise the owner's own details win and the listing fills what is blank
    update businesses b set
      name        = l.name,   -- the claim was approved for this business name; it can be renamed in the dashboard
      slug        = coalesce(b.slug, l.slug),
      category    = case when b.category = 'other' then l.category else b.category end,
      subcategory = coalesce(nullif(b.subcategory, ''), l.subcategory),
      city        = coalesce(nullif(b.city, ''), l.city),
      suburb      = coalesce(nullif(b.suburb, ''), l.suburb),
      province    = coalesce(nullif(b.province, ''), l.province),
      address     = coalesce(nullif(b.address, ''), l.address),
      lat         = case when b.lat is null or b.lon is null then l.lat else b.lat end,
      lon         = case when b.lat is null or b.lon is null then l.lon else b.lon end,
      phone       = coalesce(nullif(b.phone, ''), l.phone),
      whatsapp    = coalesce(nullif(b.whatsapp, ''), l.whatsapp),
      website     = coalesce(nullif(b.website, ''), l.website),
      facebook    = coalesce(nullif(b.facebook, ''), l.facebook),
      instagram   = coalesce(nullif(b.instagram, ''), l.instagram),
      hours       = coalesce(b.hours, l.hours),
      tags        = case when coalesce(b.tags, '[]'::jsonb) = '[]'::jsonb then l.tags else b.tags end,
      amenities   = coalesce(b.amenities, l.amenities),
      price_range = coalesce(nullif(b.price_range, ''), l.price_range),
      like_count  = coalesce(b.like_count, 0) + coalesce(l.like_count, 0),
      is_active   = true,
      claim_status = 'claimed'
    where b.id = o;
  else
    insert into businesses (id, owner_id, name, slug, category, subcategory, city, suburb, province,
      address, lat, lon, phone, whatsapp, website, facebook, instagram, hours, tags, amenities,
      price_range, like_count, is_active, claim_status)
    values (o, p_owner, l.name, l.slug, l.category, l.subcategory, l.city, l.suburb, l.province,
      l.address, l.lat, l.lon, l.phone, l.whatsapp, l.website, l.facebook, l.instagram, l.hours,
      l.tags, l.amenities, l.price_range, coalesce(l.like_count, 0), true, 'claimed');
  end if;

  -- move what points at the listing (drop rows that would duplicate the owner's)
  update menu_items set business_id = o where business_id = p_listing;
  update business_reports set business_id = o where business_id = p_listing;
  update business_hours set business_id = o
    where business_id = p_listing and not exists (select 1 from business_hours where business_id = o);
  delete from business_hours where business_id = p_listing;

  delete from reactions r where r.entity_id = p_listing and exists (select 1 from reactions x
    where x.user_id = r.user_id and x.entity_type = r.entity_type and x.entity_id = o and x.type = r.type);
  update reactions set entity_id = o where entity_id = p_listing;

  delete from saved_items s where s.entity_id = p_listing and exists (select 1 from saved_items x
    where x.user_id = s.user_id and x.entity_type = s.entity_type and x.entity_id = o);
  update saved_items set entity_id = o where entity_id = p_listing;

  update comments set entity_id = o where entity_id = p_listing;

  delete from place_visits v where v.place_id = p_listing and exists (select 1 from place_visits x
    where x.user_id = v.user_id and x.place_type = v.place_type and x.place_id = o);
  update place_visits set place_id = o where place_id = p_listing;
  update place_visit_log set place_id = o where place_id = p_listing;

  delete from mission_places m where m.place_id = p_listing and exists (select 1 from mission_places x
    where x.mission_id = m.mission_id and x.place_type = m.place_type and x.place_id = o);
  update mission_places set place_id = o where place_id = p_listing;

  update businesses set is_active = false, merged_into = o, claim_status = 'merged' where id = p_listing;
  return o;
end $$;

revoke all on function public.adopt_listing(text, uuid) from public, anon, authenticated;
grant execute on function public.adopt_listing(text, uuid) to service_role;

-- Undo (structure only; a merge itself is not reversed automatically):
-- drop function public.adopt_listing(text, uuid);
-- alter table public.profile_claims drop column linked_at, drop column user_id;
-- alter table public.businesses drop column merged_into;
