-- Hide menus on listings no owner has claimed (2 Dec 2026).
-- A menu (dish names, prices, photos) is the business's own content: it needs their OK before
-- Pulsefy shows it. Listings made from public info keep only facts (name, address, hours,
-- public business phone). Every client reads menu_items with is_available = true, so this hides
-- the menu on the business page, its photo strip and the /business-menu order page.
-- At the time only Zaba's Shisanyama (9 seeded items) was affected.
update public.menu_items m set is_available = false
from public.businesses b
where b.id = m.business_id and b.owner_id is null and m.is_available;

-- Undo (once the owner has claimed the listing and agreed):
-- update public.menu_items set is_available = true where id in (
--   '609a2c78-154b-4033-924f-349e9ff9d0ce','71decc0f-0d97-4b19-aad3-4221b5b7ac43','a930943b-a069-4869-a175-20f2840cb286',
--   '4624a20b-5752-4b48-b082-3cfe804eabc7','332e2cb2-e823-4486-a72b-52f3e8e26284','8397705c-785e-4204-a00a-900e50bd9afd',
--   'd654f7e1-ed9a-4d56-96d0-93b7d4b52d1d','63074db2-044b-492f-b2ac-ea564c65fbe6','6c94044d-b18a-4d63-bb94-65dbf885d756');
