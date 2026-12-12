-- One active consent per lead / Instagram / TikTok (12 Dec 2026). The API's 409 "Already on the list" check
-- (POST /admin/organiser-consents) reads then inserts, so two taps at the same instant could both pass;
-- these partial unique indexes make the database refuse the second one (23505 → 409 in the API).
-- Withdrawn rows don't count, so a withdrawn organiser can be added again.
create unique index if not exists organiser_consents_active_lead_uq
  on public.organiser_consents (lead_id) where status = 'active' and lead_id is not null;
create unique index if not exists organiser_consents_active_ig_uq
  on public.organiser_consents (lower(instagram)) where status = 'active' and instagram is not null;
create unique index if not exists organiser_consents_active_tt_uq
  on public.organiser_consents (lower(tiktok)) where status = 'active' and tiktok is not null;
