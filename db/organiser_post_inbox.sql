-- Organiser post inbox (12 Dec 2026). Admin 🤝 Organisers tab → "New posts from organisers".
-- Recent public Instagram posts from organisers who said yes (organiser_consents: status 'active' and
-- allow_post_events). Filled by scripts/pull-organiser-posts.js (GitHub Actions "Organiser post pull",
-- run by hand or from the admin assistant). A post is 'drafted' once an admin opens it with Lumi on
-- /organizer, or 'dismissed'. Images are copied to the private 'organiser-inbox' bucket (no policies:
-- service role only; the admin API hands out 1-hour signed URLs).
-- Kept: drafted/dismissed 30 days after the decision, new 60 days (lib/retention.js). Withdrawing the
-- consent deletes its rows and files (PATCH /admin/organiser-consents/:id); the FK cascade covers a
-- deleted consent row.
-- Admin-only: read/written through /api/admin/organiser-posts (service role). No client policies.

insert into storage.buckets (id, name, public) values ('organiser-inbox', 'organiser-inbox', false)
on conflict (id) do nothing;

create table if not exists public.organiser_post_inbox (
  id          uuid primary key default gen_random_uuid(),
  consent_id  uuid not null references public.organiser_consents(id) on delete cascade,
  platform    text not null default 'instagram' check (platform in ('instagram','tiktok')),
  post_url    text not null unique check (post_url ~ '^https://'),
  caption     text check (char_length(caption) <= 4000),
  image_path  text,
  posted_at   timestamptz,
  status      text not null default 'new' check (status in ('new','drafted','dismissed')),
  fetched_at  timestamptz not null default now(),
  decided_at  timestamptz
);

create index if not exists organiser_post_inbox_status_idx on public.organiser_post_inbox (status, posted_at desc);
create index if not exists organiser_post_inbox_consent_idx on public.organiser_post_inbox (consent_id);

alter table public.organiser_post_inbox enable row level security;
revoke all on public.organiser_post_inbox from anon, authenticated;
grant all on public.organiser_post_inbox to service_role;
