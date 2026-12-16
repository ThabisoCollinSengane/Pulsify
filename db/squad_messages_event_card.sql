-- 16 Dec 2026: a squad chat message can carry an event card (Squads "+ Add Event" / "Pick from Pulsefy").
-- Applied to production via the Supabase MCP. Insert/select stay under the existing smsg_* policies.
alter table public.squad_messages add column if not exists event_id text references public.events(id) on delete set null;
