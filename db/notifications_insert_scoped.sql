-- 29 Nov 2026. Any signed-in user could insert a notification into anyone's inbox
-- (only from_user_id had to be theirs). Likes/follows/comments come from security-definer
-- triggers and the API uses the service role, so the only client cross-user insert left is
-- a business telling a customer their pickup order is ready.
drop policy if exists notif_insert_authed on public.notifications;
create policy notif_insert_authed on public.notifications for insert to authenticated
with check (
  (user_id = (select auth.uid()) and from_user_id is null)
  or (
    type = 'order_ready' and entity_type = 'pickup_order'
    and from_user_id = (select auth.uid())
    and exists (
      select 1 from public.pickup_orders o join public.businesses b on b.id = o.business_id
      where o.id::text = notifications.entity_id and o.user_id = notifications.user_id
        and b.owner_id = (select auth.uid())
    )
  )
);
