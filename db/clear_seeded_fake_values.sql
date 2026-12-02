-- Applied 2 Dec 2026 (migration clear_seeded_fake_ratings_and_stock_photos).
-- Seeded listings carried made-up ratings/review counts and Unsplash stock photos shown as the real venue.
-- Keep the old values (service-role only) so this can be undone, then clear them: cards show "New" + a category icon.
CREATE TABLE IF NOT EXISTS public._seed_values_backup_20261202 AS
  SELECT id, name, rating, review_count, cover_image_url, now() AS backed_up_at
  FROM public.businesses
  WHERE is_active AND (cover_image_url ILIKE '%unsplash%' OR review_count > 0);
ALTER TABLE public._seed_values_backup_20261202 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public._seed_values_backup_20261202 FROM anon, authenticated;

UPDATE public.businesses b SET
  rating = NULL,
  review_count = 0,
  cover_image_url = CASE WHEN b.cover_image_url ILIKE '%unsplash%' THEN NULL ELSE b.cover_image_url END
WHERE b.id IN (SELECT id FROM public._seed_values_backup_20261202);
-- Undo: UPDATE businesses b SET rating = k.rating, review_count = k.review_count, cover_image_url = k.cover_image_url
--       FROM _seed_values_backup_20261202 k WHERE k.id = b.id;
