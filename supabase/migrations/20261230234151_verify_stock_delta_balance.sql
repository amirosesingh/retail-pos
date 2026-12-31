-- Apply only to the reviewed writer with exact movement replay protection.
-- The migration runner owns the transaction. No recorded movement is replayed.
DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_catalog.pg_proc p
    WHERE p.oid = 'public.stock_apply_delta(uuid,uuid,text,integer)'::regprocedure
      AND p.prosecdef
      AND md5(replace(p.prosrc, E'\r\n', E'\n')) = '09aa9eea1317191e72abd7a75b7ed67d'
  ) OR NOT EXISTS (
    SELECT FROM pg_catalog.pg_trigger t
    WHERE t.tgrelid = 'public.products'::regclass
      AND t.tgname = 'products_set_updated_at'
      AND t.tgfoid = 'public.update_updated_at_column()'::regprocedure
      AND t.tgenabled IN ('O', 'A')
  ) THEN
    RAISE EXCEPTION 'Unexpected stock writer or product timestamp trigger. Check the migration baseline.';
  END IF;
END;
$preflight$;

-- The general timestamp trigger uses the transaction start. A transaction
-- waiting for a row lock can have started before the newly committed row.
-- Only correct a backwards timestamp on a changed stock map. Stale inputs
-- still go through products_aa_stale_guard before either timestamp trigger.
CREATE FUNCTION private.stock_balance_timestamp() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog
AS $clock$
BEGIN
  NEW.updated_at := greatest(OLD.updated_at, clock_timestamp());
  RETURN NEW;
END;
$clock$;
REVOKE ALL ON FUNCTION private.stock_balance_timestamp() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER products_stock_balance_timestamp
BEFORE UPDATE OF stock_by_store ON public.products
FOR EACH ROW WHEN (NEW.stock_by_store IS DISTINCT FROM OLD.stock_by_store
                   AND NEW.updated_at < OLD.updated_at)
EXECUTE FUNCTION private.stock_balance_timestamp();

CREATE OR REPLACE FUNCTION public.stock_apply_delta(
  _movement_id uuid, _product_id uuid, _store_id text, _delta integer
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $stock$
DECLARE
  _stock jsonb;
  _current integer;
  _next integer;
  _total integer;
BEGIN
  IF _movement_id IS NULL OR _product_id IS NULL THEN
    RAISE EXCEPTION 'movement id and product id are required';
  END IF;
  IF _store_id IS NULL OR NOT public.store_visible(_store_id) THEN
    RAISE EXCEPTION 'You can only adjust stock for your own branch';
  END IF;

  INSERT INTO public.stock_delta_applied (movement_id, product_id, store_id, delta)
  VALUES (_movement_id, _product_id, _store_id, COALESCE(_delta, 0))
  ON CONFLICT (movement_id) DO NOTHING;
  IF NOT FOUND THEN
    PERFORM 1 FROM public.stock_delta_applied AS accepted
    WHERE accepted.movement_id = _movement_id AND accepted.product_id = _product_id
      AND accepted.store_id = _store_id AND accepted.delta = COALESCE(_delta, 0)
    FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'POS_STOCK_MOVEMENT_EVIDENCE_CONFLICT';
    END IF;
    SELECT COALESCE((stock_by_store ->> _store_id)::int, 0) INTO _current
      FROM public.products WHERE id = _product_id;
    RETURN COALESCE(_current, 0);
  END IF;

  SELECT COALESCE(stock_by_store, '{}'::jsonb) INTO _stock
    FROM public.products WHERE id = _product_id FOR UPDATE;
  IF _stock IS NULL THEN
    RAISE EXCEPTION 'Unknown product';
  END IF;

  _current := COALESCE((_stock ->> _store_id)::int, 0);
  _next := _current + COALESCE(_delta, 0);
  _stock := jsonb_set(_stock, ARRAY[_store_id], to_jsonb(_next), true);
  SELECT COALESCE(SUM(value::int), 0) INTO _total FROM jsonb_each_text(_stock);

  -- Derive the delta from the locked row and keep its timestamp through the
  -- stale check. The product triggers own the new timestamp and row version.
  UPDATE public.products
     SET stock_by_store = _stock, stock_quantity = _total
   WHERE id = _product_id;

  -- A BEFORE trigger may skip the write without raising. Check both the
  -- affected row and the final persisted balances after all row triggers.
  -- Raising here rolls back the movement marker in the same transaction.
  IF NOT FOUND OR NOT EXISTS (
    SELECT FROM public.products
    WHERE id = _product_id AND stock_by_store = _stock AND stock_quantity = _total
  ) THEN
    RAISE EXCEPTION 'POS_STOCK_BALANCE_NOT_CONFIRMED';
  END IF;
  RETURN _next;
END;
$stock$;
