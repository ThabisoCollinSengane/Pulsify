-- Likes on Quicket events (3 Dec 2026)
-- Quicket events (ids 'qkt_<number>') are not rows in public.events, so the
-- event_likes -> events foreign key refused every like on them.
-- Replace the FK with a check: the id must be a real event or a Quicket id.
-- event_attendances keeps its FK (user-profile.html embeds events through it);
-- "going" is hidden on Quicket events instead.

alter table public.event_likes drop constraint if exists event_likes_event_id_fkey;

create or replace function public.check_event_like_target()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.event_id ~ '^qkt_[0-9]{1,12}$' or exists (select 1 from events where id = new.event_id) then
    return new;
  end if;
  raise exception 'Event not found' using errcode = '23503';
end $$;
revoke execute on function public.check_event_like_target() from public, anon, authenticated;

drop trigger if exists trg_check_event_like_target on public.event_likes;
create trigger trg_check_event_like_target before insert or update of event_id on public.event_likes
  for each row execute function public.check_event_like_target();

-- Keep the old ON DELETE CASCADE behaviour for real events.
create or replace function public.delete_event_likes()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  delete from event_likes where event_id = old.id;
  return old;
end $$;
revoke execute on function public.delete_event_likes() from public, anon, authenticated;

drop trigger if exists trg_delete_event_likes on public.events;
create trigger trg_delete_event_likes after delete on public.events
  for each row execute function public.delete_event_likes();

-- Undo:
-- drop trigger trg_check_event_like_target on public.event_likes;
-- drop trigger trg_delete_event_likes on public.events;
-- delete from public.event_likes l where not exists (select 1 from public.events e where e.id = l.event_id);
-- alter table public.event_likes add constraint event_likes_event_id_fkey
--   foreign key (event_id) references public.events(id) on delete cascade;
