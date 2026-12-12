-- Organiser consent list (12 Dec 2026). Admin 🤝 Organisers tab (apps/admin/index.html).
-- The record (POPIA) of which organisers said yes to Pulsefy posting their content, when, how,
-- and what they allowed:
--   allow_post_events  we may post their events/posters on Pulsefy and our socials
--   allow_contact      we may show their WhatsApp/socials on their events
-- Later steps (a script that pulls their posts, showing contact details) must only use rows with
-- status = 'active' and the matching allow_* flag. Withdrawn rows are kept as the record.
-- Contact formats = the CHECKs on events.organiser_* (db/event_contact_fields.sql).
-- Admin-only: read/written through /api/admin/organiser-consents (service role). No client policies.

create table if not exists public.organiser_consents (
  id                uuid primary key default gen_random_uuid(),
  organiser_name    text not null check (char_length(organiser_name) between 1 and 80),
  instagram         text check (instagram ~ '^[A-Za-z0-9._]{1,30}$'),
  tiktok            text check (tiktok ~ '^[A-Za-z0-9._]{1,30}$'),
  facebook          text check (facebook ~ '^[A-Za-z0-9.-]{1,60}$'),
  whatsapp          text check (whatsapp ~ '^27(6[0-9]|7[0-9]|8[1-5])[0-9]{7}$'),
  consent_at        date not null default current_date,
  consent_how       text not null check (consent_how in ('whatsapp','dm','email','call','in_person')),
  consent_note      text check (char_length(consent_note) <= 300),
  allow_post_events boolean not null default true,
  allow_contact     boolean not null default false,
  status            text not null default 'active' check (status in ('active','withdrawn')),
  withdrawn_at      timestamptz,
  lead_id           uuid references public.scraped_leads(id) on delete set null,
  created_by        uuid references public.profiles(id),
  created_at        timestamptz default now(),
  updated_at        timestamptz default now()
);

create index if not exists organiser_consents_instagram_idx on public.organiser_consents (lower(instagram));
create index if not exists organiser_consents_tiktok_idx on public.organiser_consents (lower(tiktok));

alter table public.organiser_consents enable row level security;
revoke all on public.organiser_consents from anon, authenticated;
grant all on public.organiser_consents to service_role;
