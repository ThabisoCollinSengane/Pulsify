-- Premium = 30 days per payment (no auto-debit). Applied 29 Nov 2026.
-- Each confirmed premium payment adds 30 days on top of any time left.
-- The 4am event-cleanup cron sets subscription_type back to 'free' once
-- premium_expires_at has passed.

alter table public.profiles add column if not exists premium_expires_at timestamptz;
alter table public.payments add column if not exists premium_applied_at timestamptz;

create or replace function public.apply_premium_payment(p_payment uuid)
returns timestamptz
language plpgsql security definer set search_path to 'public'
as $function$
declare pay record; cur timestamptz; until timestamptz;
begin
  select * into pay from payments where id = p_payment for update;
  if not found or pay.status <> 'success' or pay.type not in ('subscription_organizer','subscription_business') then return null; end if;
  if pay.premium_applied_at is not null then
    select premium_expires_at into until from profiles where id = pay.user_id; return until;
  end if;
  select premium_expires_at into cur from profiles where id = pay.user_id;
  until := greatest(coalesce(cur, now()), now()) + interval '30 days';
  update profiles set subscription_type = 'premium', premium_expires_at = until where id = pay.user_id;
  update payments set premium_applied_at = now() where id = p_payment;
  return until;
end $function$;

revoke execute on function public.apply_premium_payment(uuid) from public, anon, authenticated;
grant execute on function public.apply_premium_payment(uuid) to service_role;

-- Clients may not set their own expiry: added to guard_profile_write.
