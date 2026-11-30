-- 29 Nov 2026. Event ids and image/link URLs end up inside HTML attributes and onclick
-- handlers. Business events are inserted from the client with a client-built id, so the
-- DB enforces safe shapes (no quotes, brackets, spaces or javascript: URLs).
alter table public.events add constraint events_id_safe check (id ~ '^[A-Za-z0-9_.:-]{1,120}$');
alter table public.events add constraint events_image_url_safe check (image_url is null or image_url ~ '^https?://[^"''<>[:space:]]+$');
alter table public.promotions add constraint promotions_external_url_safe check (external_url is null or external_url ~ '^https?://[^"''<>[:space:]]+$');
alter table public.promotions add constraint promotions_image_url_safe check (image_url is null or image_url ~ '^https?://[^"''<>[:space:]]+$');
