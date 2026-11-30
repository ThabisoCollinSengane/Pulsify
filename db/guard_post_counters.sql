-- Clients can't fake a post's like/comment/repost counts (30 Nov 2026). The counts are kept
-- by the _sync_* triggers (they run nested, so is_client_call() is false for them).
CREATE OR REPLACE FUNCTION public.guard_post_photo_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not is_client_call() then return new; end if;
  if (tg_op = 'INSERT' and new.image_url is not null)
     or (tg_op = 'UPDATE' and new.image_url is distinct from old.image_url and new.image_url is not null) then
    raise exception 'PHOTO_POSTS_VIA_API' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    new.like_count := 0; new.comment_count := 0; new.repost_count := 0;
  else
    new.like_count := old.like_count; new.comment_count := old.comment_count;
    new.repost_count := old.repost_count; new.user_id := old.user_id;
  end if;
  return new;
end $function$;
