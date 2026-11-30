-- 30 Nov 2026 · Beta: no orders of any kind until payments go live (feature_flags.paystack_live).
-- The API (service role) checks the same flag in POST /pickup-orders; the pages stop at the Checkout tap.
begin;
drop policy if exists pickup_orders_insert_anon on public.pickup_orders;
create policy pickup_orders_insert_anon on public.pickup_orders for insert
with check (
  coalesce(status, 'pending') = 'pending'
  and exists (select 1 from public.businesses b where b.id = pickup_orders.business_id)
  and exists (select 1 from public.feature_flags f where f.key = 'paystack_live' and f.enabled)
);
commit;
