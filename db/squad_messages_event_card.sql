-- 16 Dec 2026: a squad chat message can carry an event card (Squads "+ Add Event" / "Pick from Pulsefy").
-- Applied to production via the Supabase MCP. Insert/select stay under the existing smsg_* policies.
alter table public.squad_messages add column if not exists event_id text references public.events(id) on delete set null;

-- 16 Dec 2026 (later): map events can come from Quicket listings that aren't rows in events, so the chat card
-- is a small snapshot written with the message (event_id stays for old rows). Rendered with escaping only.
alter table public.squad_messages add column if not exists event_card jsonb
  check (event_card is null or (jsonb_typeof(event_card) = 'object' and pg_column_size(event_card) <= 1500));
