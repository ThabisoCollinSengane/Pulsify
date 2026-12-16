-- Drops (16 Dec 2026). Pulsefy is the middleman: a creator films a real visit to a business or event,
-- Pulsefy arranges the meal/tickets (given by the business, or paid by Pulsefy up to R1500), the
-- creator and the business never get each other's contacts. No money moves in the app: these are records.
-- Admin-only for now (PR 1): read/written through /api/admin/creators, /api/admin/drops (service role)
-- and POST /api/creator/apply, GET /api/creator/me (own row, service role). No client policies.

create table if not exists public.drop_creators (
  user_id          uuid primary key references public.profiles(id) on delete cascade,
  status           text not null default 'applied' check (status in ('applied','approved','rejected','suspended')),
  handle_instagram text check (handle_instagram ~ '^[A-Za-z0-9._]{1,30}$'),
  handle_tiktok    text check (handle_tiktok ~ '^[A-Za-z0-9._]{1,30}$'),
  city             text check (char_length(city) <= 60),
  followers_note   text check (char_length(followers_note) <= 100),
  about            text check (char_length(about) <= 500),
  applied_at       timestamptz not null default now(),
  reviewed_at      timestamptz,
  reviewed_by      uuid references public.profiles(id) on delete set null,
  check (handle_instagram is not null or handle_tiktok is not null)
);

-- business_id / event_id: no FK, so deleting a listing or event never blocks or rewrites the record.
-- Same safe shape as events.id (db/safe_ids_and_urls.sql); the API checks they exist.
create table if not exists public.drops (
  id                 uuid primary key default gen_random_uuid(),
  kind               text not null check (kind in ('venue','event')),
  business_id        text check (business_id ~ '^[A-Za-z0-9_.:-]{1,120}$'),
  event_id           text check (event_id ~ '^[A-Za-z0-9_.:-]{1,120}$'),
  title              text not null check (char_length(title) between 1 and 80),
  brief              text check (char_length(brief) <= 1000),
  offer_text         text check (char_length(offer_text) <= 200),
  funded_by          text not null check (funded_by in ('business','pulsefy')),
  pulsefy_budget_zar int check (pulsefy_budget_zar between 0 and 1500),
  status             text not null default 'LEAD' check (status in ('LEAD','PITCHED','ACCEPTED','BRIEFED','SCHEDULED',
                       'IN_PROGRESS','CONTENT_SUBMITTED','IN_REVIEW','APPROVED','POSTED','COMPLETED','REJECTED',
                       'SKIP_ATTEMPT','NO_SHOW')),
  creator_id         uuid references public.drop_creators(user_id) on delete set null,
  scheduled_for      timestamptz,
  night              boolean not null default false,
  safety_plan        jsonb,
  content_url        text check (content_url ~ '^https?://[^"''<>[:space:]]+$' and char_length(content_url) <= 300),
  created_by         uuid references public.profiles(id) on delete set null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  check ((kind = 'venue' and business_id is not null and event_id is null)
      or (kind = 'event' and event_id is not null and business_id is null)),
  check (pulsefy_budget_zar is null or funded_by = 'pulsefy')
);
create index if not exists drops_status_idx on public.drops (status, created_at desc);
create index if not exists drops_creator_idx on public.drops (creator_id);

-- Append-only: service_role gets SELECT + INSERT only (a cascade from drops still deletes).
create table if not exists public.drop_status_history (
  id          uuid primary key default gen_random_uuid(),
  drop_id     uuid not null references public.drops(id) on delete cascade,
  from_status text,
  to_status   text not null,
  actor_id    uuid references public.profiles(id) on delete set null,
  note        text check (char_length(note) <= 300),
  created_at  timestamptz not null default now()
);
create index if not exists drop_status_history_drop_idx on public.drop_status_history (drop_id, created_at);

alter table public.drop_creators enable row level security;
alter table public.drops enable row level security;
alter table public.drop_status_history enable row level security;
revoke all on public.drop_creators, public.drops, public.drop_status_history from anon, authenticated;
grant all on public.drop_creators, public.drops to service_role;
revoke all on public.drop_status_history from service_role;
grant select, insert on public.drop_status_history to service_role;

-- Stage 3 (16 Dec 2026, applied via the Supabase MCP): Drop results.
-- page_views action 'drop' (target '<drop id>:view|pin|directions|tickets', random device id only) and a
-- results snapshot saved on COMPLETED (page views go after 90 days). lib/shared.js dropResults().
alter table public.page_views drop constraint if exists page_views_action_check;
alter table public.page_views add constraint page_views_action_check check (action is null or action = any (array['tab','open_event','open_place','search','lumi','share','signup_click','get_tickets','drop']));
alter table public.drops add column if not exists results jsonb check (results is null or (jsonb_typeof(results) = 'object' and pg_column_size(results) <= 2000));
