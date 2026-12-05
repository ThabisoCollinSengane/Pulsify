-- Post with Lumi (5 Dec 2026): one row per AI draft, so each organiser gets a daily cap (Groq cost).
-- Service role only (RLS on, no policies). Applied to cjzewfvtdayjgjdpdmln.
create table if not exists public.lumi_draft_log (
  user_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists lumi_draft_log_user_time on public.lumi_draft_log (user_id, created_at desc);
alter table public.lumi_draft_log enable row level security;
revoke all on public.lumi_draft_log from anon, authenticated;
grant select, insert, delete on public.lumi_draft_log to service_role;
