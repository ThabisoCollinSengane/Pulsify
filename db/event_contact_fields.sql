-- Organiser contact on an event (12 Dec 2026).
-- Fans see small WhatsApp / Instagram / TikTok / Facebook icons on the event page and on their RSVP ticket
-- ("Questions? Ask the organiser"). Set from the organiser dashboard (POST /events, PATCH /events/:id),
-- which normalise the values first (api/events/index.js cleanContacts):
--   organiser_whatsapp   SA cellphone as 27XXXXXXXXX (06x, 07x, 081-085; no 086/087 call-centre numbers)
--   organiser_instagram  account name only, no '@', no link
--   organiser_tiktok     account name only, no '@', no link
--   organiser_facebook   page name only (the part after facebook.com/)
-- events has table-level client grants (writes under RLS), so these CHECKs are what guard the formats.
-- All nullable; the app falls back to contacts written in the description.

alter table public.events
  add column if not exists organiser_whatsapp text
    check (organiser_whatsapp ~ '^27(6[0-9]|7[0-9]|8[1-5])[0-9]{7}$'),
  add column if not exists organiser_instagram text
    check (organiser_instagram ~ '^[A-Za-z0-9._]{1,30}$'),
  add column if not exists organiser_tiktok text
    check (organiser_tiktok ~ '^[A-Za-z0-9._]{1,30}$'),
  add column if not exists organiser_facebook text
    check (organiser_facebook ~ '^[A-Za-z0-9.-]{1,60}$');
