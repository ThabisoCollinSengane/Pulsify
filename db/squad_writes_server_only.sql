-- Squad points, totals and admin roles can only be written by the API (30 Nov 2026).
-- Before: any member could insert squad_points with any value straight from the browser,
-- a squad admin could set squads.total_points / member_count, and a member could make
-- themselves the squad admin (update own squad_members.role, or join with role 'admin').
DROP POLICY IF EXISTS squad_points_insert ON public.squad_points;
REVOKE INSERT ON public.squad_points FROM anon, authenticated;

DROP POLICY IF EXISTS squads_insert ON public.squads;
DROP POLICY IF EXISTS squads_update ON public.squads;
REVOKE INSERT, UPDATE ON public.squads FROM anon, authenticated;

DROP POLICY IF EXISTS sm_update ON public.squad_members;
REVOKE UPDATE ON public.squad_members FROM anon, authenticated;
DROP POLICY IF EXISTS sm_insert ON public.squad_members;
CREATE POLICY sm_insert ON public.squad_members FOR INSERT
  WITH CHECK (user_id = (SELECT auth.uid()) AND role = 'member' AND can_join_squad(squad_id, (SELECT auth.uid())));

-- One squad check-in per member per event
CREATE UNIQUE INDEX IF NOT EXISTS squad_points_one_checkin
  ON public.squad_points (squad_id, user_id, event_id) WHERE activity_type = 'squad_checkin';
