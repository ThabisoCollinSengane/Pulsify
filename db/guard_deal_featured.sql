-- Businesses can't mark their own deal as featured (it ranks deals higher in the feed).
-- Only admins / the service role set it (30 Nov 2026).
CREATE OR REPLACE FUNCTION public.guard_deal_write()
 RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT is_client_call() OR is_admin() THEN RETURN NEW; END IF;
  NEW.is_featured := CASE WHEN TG_OP = 'INSERT' THEN false ELSE OLD.is_featured END;
  RETURN NEW;
END $function$;
REVOKE EXECUTE ON FUNCTION public.guard_deal_write() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_guard_deal_write ON public.deals;
CREATE TRIGGER trg_guard_deal_write BEFORE INSERT OR UPDATE ON public.deals
  FOR EACH ROW EXECUTE FUNCTION public.guard_deal_write();
