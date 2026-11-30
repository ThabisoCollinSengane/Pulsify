-- 30 Nov 2026 · POPIA / GDPR. Applied live as migration popia_consent_and_access.

-- Marketing email needs opt-in (POPIA s69). New accounts start opted out; the sign-up form's
-- unticked checkbox passes marketing_opt_in in the auth metadata. Existing values are kept.
alter table public.profiles alter column marketing_opt_in set default false;
alter table public.profiles add column if not exists marketing_consent_at timestamptz;

create or replace function public.stamp_marketing_consent() returns trigger
language plpgsql set search_path to 'public' as $$
begin
  if new.marketing_opt_in and (tg_op = 'INSERT' or old.marketing_opt_in is distinct from true) then
    new.marketing_consent_at := now();
  end if;
  return new;
end $$;
drop trigger if exists trg_stamp_marketing_consent on public.profiles;
create trigger trg_stamp_marketing_consent before insert or update of marketing_opt_in on public.profiles
  for each row execute function public.stamp_marketing_consent();
revoke execute on function public.stamp_marketing_consent() from public, anon, authenticated;

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path to 'public' as $function$
BEGIN
  INSERT INTO public.profiles (id, email, display_name, avatar_url, username, marketing_opt_in, created_at, updated_at)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(NEW.raw_user_meta_data->>'full_name', split_part(NEW.email, '@', 1)),
    NEW.raw_user_meta_data->>'avatar_url',
    'user_' || substr(NEW.id::text, 1, 8),
    COALESCE((NEW.raw_user_meta_data->>'marketing_opt_in')::boolean, false),
    NOW(), NOW()
  );
  RETURN NEW;
END;
$function$;

-- Data minimisation: organisers see who bought and checked in, not buyers' email/phone.
-- (Column grants: a client select of buyer_email / customer_email now fails.)
revoke select on public.bookings from authenticated;
grant select (id, booking_ref, event_id, tier_id, user_id, buyer_name, quantity, unit_price, commission, total_paid,
  status, paystack_ref, qr_data, checked_in, checked_in_at, created_at, updated_at, qr_token, payout_id)
  on public.bookings to authenticated;
revoke select on public.siza_orders from authenticated;
grant select (id, event_id, conversation_id, customer_name, quantity, total_cents, state, paystack_reference, created_at)
  on public.siza_orders to authenticated;
