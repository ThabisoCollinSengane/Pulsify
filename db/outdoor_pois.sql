-- Map "Outdoors" layer (29 Nov 2026): beaches, parks, nature reserves and viewpoints from
-- OpenStreetMap (ODbL — credit "© OpenStreetMap contributors"), stored in the existing
-- public.pois table. Filled by lib/outdoor.js from the daily event-cleanup cron (weekly refresh).
ALTER TABLE public.pois ADD COLUMN IF NOT EXISTS osm_id text;
ALTER TABLE public.pois ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'community';
ALTER TABLE public.pois ADD COLUMN IF NOT EXISTS refreshed_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS pois_osm_id_uidx ON public.pois (osm_id);
ALTER TABLE public.pois DROP CONSTRAINT IF EXISTS pois_category_check;
ALTER TABLE public.pois ADD CONSTRAINT pois_category_check CHECK (category = ANY (ARRAY[
  'taxi_rank','atm','fuel','pharmacy','supermarket','bus_stop','clinic','other',
  'beach','park','viewpoint']));
