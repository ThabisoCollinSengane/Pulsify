-- Email threads (16 Dec 2026). /leads → Inbox: the team emails anyone from hello@pulsefy.co.za
-- (POST /api/leads/threads), answers in the same conversation, and replies read from the mailbox
-- (POST /api/leads/check-replies, lib/inbox.js, read-only) are filed into the matching thread.
-- A thread whose address is a lead's email is linked (lead_id) and the send is also logged on the lead.
-- email_suppressions: addresses that said STOP / used the unsubscribe link; never emailed again.
-- Kept: messages 12 months, then threads left without messages are deleted (lib/retention.js).
-- Admin-only: read/written through /api/leads/threads* (service role). No client policies.

create table if not exists public.email_threads (
  id               uuid primary key default gen_random_uuid(),
  contact_email    text not null check (contact_email = lower(contact_email) and char_length(contact_email) between 3 and 120),
  contact_name     text check (char_length(contact_name) <= 120),
  subject          text not null check (char_length(subject) between 1 and 300),
  lead_id          uuid references public.scraped_leads(id) on delete set null,
  status           text not null default 'open' check (status in ('open','closed')),
  unread           boolean not null default false,
  opted_out        boolean not null default false,          -- they replied STOP (thread stays open, marked)
  last_message_at  timestamptz not null default now(),
  last_direction   text check (last_direction in ('out','in')),
  snippet          text check (char_length(snippet) <= 160),     -- start of the latest message, for the list
  created_by       uuid references public.profiles(id) on delete set null,
  created_at       timestamptz not null default now()
);

create table if not exists public.email_messages (
  id           uuid primary key default gen_random_uuid(),
  thread_id    uuid not null references public.email_threads(id) on delete cascade,
  direction    text not null check (direction in ('out','in')),
  message_id   text unique check (char_length(message_id) <= 300),   -- "<…@…>"; ours are <uuid@pulsefy.co.za>; NULLs allowed
  in_reply_to  text check (char_length(in_reply_to) <= 300),
  refs         text[] not null default '{}',      -- the References header (Message-IDs)
  subject      text check (char_length(subject) <= 300),
  body         text not null check (char_length(body) <= 10000),
  sent_by      uuid references public.profiles(id) on delete set null,
  delivery     text check (delivery in ('sent','failed','received')),
  created_at   timestamptz not null default now()
);

create table if not exists public.email_suppressions (
  email_lower text primary key check (email_lower = lower(email_lower)),
  reason      text not null default 'stop' check (reason in ('stop','unsubscribe')),
  created_at  timestamptz not null default now()
);

-- Inbox list (status filter, newest first), unread badge, matching replies by address.
-- (message_id is UNIQUE above: many NULLs are allowed, and the API can upsert ON CONFLICT (message_id).)
create index if not exists email_threads_list_idx    on public.email_threads (status, last_message_at desc);
create index if not exists email_threads_contact_idx on public.email_threads (contact_email, last_message_at desc);
create index if not exists email_threads_unread_idx  on public.email_threads (unread) where unread;
create index if not exists email_threads_lead_idx    on public.email_threads (lead_id) where lead_id is not null;
create index if not exists email_messages_thread_idx on public.email_messages (thread_id, created_at);
create index if not exists email_messages_created_idx on public.email_messages (created_at);

alter table public.email_threads      enable row level security;
alter table public.email_messages     enable row level security;
alter table public.email_suppressions enable row level security;
revoke all on public.email_threads, public.email_messages, public.email_suppressions from anon, authenticated;
grant select, insert, update, delete on public.email_threads, public.email_messages, public.email_suppressions to service_role;
