-- 29 Nov 2026. Tier edits go through PATCH /api/events/:id (service role), which
-- locks a tier's price once it has sales and keeps capacity >= sold.
-- A direct client UPDATE could reset `sold` to 0 and oversell, so clients may only insert.
drop policy if exists tiers_update_own on public.ticket_tiers;
drop policy if exists tiers_delete_own on public.ticket_tiers;
