-- 11 Dec 2026: reading squad_members failed for every signed-in user with
-- 42P17 "infinite recursion detected in policy for relation squad_members".
-- squads_read looked into squad_members, and sm_select looked into squads, so
-- each policy ran the other. squads_read now asks a definer helper instead,
-- which reads squad_members without RLS and only about the caller.

create or replace function public.in_my_squad(p_squad_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (
    select 1 from squad_members
    where squad_id = p_squad_id and user_id = auth.uid()
  );
$$;

revoke all on function public.in_my_squad(uuid) from public;
grant execute on function public.in_my_squad(uuid) to anon, authenticated, service_role;

drop policy if exists squads_read on public.squads;
create policy squads_read on public.squads for select
  using (is_public = true or public.in_my_squad(id));

-- Undo:
-- drop policy if exists squads_read on public.squads;
-- create policy squads_read on public.squads for select using ((is_public = true) OR (EXISTS (
--   select 1 from squad_members where squad_members.squad_id = squads.id
--   and squad_members.user_id = (select auth.uid()))));
-- drop function if exists public.in_my_squad(uuid);
