-- Fans post only from a listed event or place they're at (11 Dec 2026).
-- POST /posts (service role) checks the fan is within 150 m (300 m until 16 Dec 2026) of a listed event or place,
-- for text posts as well as photos. RLS posts_insert_own would let a browser insert a
-- post straight into the table and skip that check, so every client INSERT is refused,
-- and client UPDATEs can't change the photo, the verified place tag or the post type.
-- Unaffected: the API (service_role), SQL run as postgres, nested triggers, and client
-- updates that leave image_url / event_id / event_name alone (business dashboard caption
-- edit). Client UPDATEs still can't touch like/comment/repost counts or user_id.
-- Replaces the body of guard_post_photo_write (db/post_location_rule.sql + the counters
-- rule from the 30 Nov security sweep); same trigger.

create or replace function public.guard_post_photo_write()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not is_client_call() then return new; end if;
  if tg_op = 'INSERT' then
    raise exception 'POSTS_VIA_API' using errcode = '42501';
  end if;
  if (new.image_url is distinct from old.image_url and new.image_url is not null)
     or new.event_id is distinct from old.event_id
     or new.event_name is distinct from old.event_name
     or new.post_type is distinct from old.post_type then
    raise exception 'PHOTO_POSTS_VIA_API' using errcode = '42501';
  end if;
  -- counters and author stay server-kept (security sweep, 30 Nov 2026)
  new.like_count := old.like_count; new.comment_count := old.comment_count;
  new.repost_count := old.repost_count; new.user_id := old.user_id;
  return new;
end $$;
revoke all on function public.guard_post_photo_write() from public, anon, authenticated;

drop trigger if exists trg_guard_post_photo_write on public.posts;
create trigger trg_guard_post_photo_write before insert or update on public.posts
  for each row execute function public.guard_post_photo_write();

-- Undo: restore the previous body (photo inserts blocked, text inserts allowed, counters reset
-- to 0 on client INSERT, counters + user_id kept on client UPDATE).
