-- The migration runner owns the transaction. Dispatch takes the product lock
-- before picking each store. Keep existing device checks, proofs and till floors.
CREATE FUNCTION private.transfer_regular_units(pid uuid, shop text, physical integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE current_run private.size_counts; counted bigint; protected bigint;
BEGIN
 SELECT * INTO current_run FROM private.size_counts
   WHERE branch=shop AND product=pid AND ends_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN physical; END IF;
 SELECT sum(on_hand),sum(fixed_left) INTO counted,protected
   FROM private.size_balances WHERE run=current_run.operation;
 IF protected IS NULL THEN RETURN physical; END IF;
 -- A stale split must not authorize dispatch. Other warehouses may still supply it.
 IF current_run.review OR counted IS DISTINCT FROM physical OR protected>physical THEN RETURN 0; END IF;
 RETURN physical-protected;
END $fn$;
REVOKE ALL ON FUNCTION private.transfer_regular_units(uuid,text,integer) FROM PUBLIC,anon,authenticated,service_role;

-- Replace only the limit in the installed, permission-checked picker. It may
-- continue into other sub-warehouses when the first has insufficient regular stock.
DO $picker$
DECLARE definition text; anchor constant text:='v_take:=LEAST(v_before,v_left);';
BEGIN
 SELECT pg_get_functiondef('private.stock_transfer_dispatch_stock_only(uuid,text,jsonb)'::regprocedure)
 INTO definition;
 IF cardinality(string_to_array(definition,anchor))<>2 OR
    position('private.native_transfer_dispatcher(p_transfer_id)' IN definition)=0 OR
    position('WHERE id=it.product_id FOR UPDATE' IN definition)=0 OR
    position('Short by % of % at the sending warehouse' IN definition)=0 THEN
   RAISE EXCEPTION 'Check the installed warehouse dispatch version before upgrading.';
 END IF;
 EXECUTE replace(definition,anchor,
    'v_take:=LEAST(private.transfer_regular_units(it.product_id,bucket.id,v_before),v_left);');
END $picker$;

CREATE OR REPLACE FUNCTION private.size_delivery() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE r uuid; k text;
BEGIN
 IF TG_OP<>'INSERT' AND OLD.activity_type='receive' AND
    (TG_OP='DELETE' OR (OLD.product_id,OLD.store_id,OLD.quantity_delta,OLD.barcode,OLD.activity_type)
     IS DISTINCT FROM (NEW.product_id,NEW.store_id,NEW.quantity_delta,NEW.barcode,NEW.activity_type)) THEN
   UPDATE private.size_counts SET review=true
     WHERE product=OLD.product_id AND branch=OLD.store_id AND ends_at IS NULL;
 END IF;
 IF TG_OP='INSERT' AND NEW.activity_type IN ('adjustment','transfer_in','transfer_out','wholesale')
   AND NEW.quantity_delta<>0 AND NOT (NEW.activity_type IN ('transfer_in','transfer_out') AND EXISTS(
     SELECT FROM private.size_counts c JOIN private.size_balances b ON b.run=c.operation
     WHERE c.branch=NEW.store_id AND c.product=NEW.product_id AND c.ends_at IS NULL
       AND b.fixed_left IS NOT NULL)) THEN
   -- Product-only movements have no verified split between sizes.
   UPDATE private.size_counts SET review=true WHERE product=NEW.product_id AND branch=NEW.store_id AND ends_at IS NULL;
 END IF;
 IF TG_OP='INSERT' AND NEW.activity_type='receive' THEN
   SELECT operation INTO r FROM private.size_counts
     WHERE product=NEW.product_id AND branch=NEW.store_id AND ends_at IS NULL FOR UPDATE;
   IF NOT FOUND THEN RETURN NULL; END IF;
   SELECT CASE WHEN p.barcode=NEW.barcode THEN '' ELSE NEW.barcode END INTO k
     FROM public.products p WHERE p.id=NEW.product_id;
   UPDATE private.size_balances SET on_hand=on_hand+NEW.quantity_delta,
       remaining=CASE WHEN fixed_left IS NULL THEN remaining
         ELSE greatest(0,on_hand+NEW.quantity_delta-fixed_left) END
     WHERE run=r AND code=k AND NEW.quantity_delta>0;
   IF NOT FOUND THEN UPDATE private.size_counts SET review=true WHERE operation=r; END IF;
 END IF;
 RETURN NULL;
END $fn$;

-- The normal dispatch and receiving workflows both emit product movements.
-- Use only provable size splits. The existing delivery logic owns all other cases.
CREATE FUNCTION private.track_regular_transfer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE r private.size_counts; available bigint; usable bigint; codes bigint;
        selected_code text; separate_left bigint; old_total bigint; resulting integer;
BEGIN
 SELECT * INTO r FROM private.size_counts WHERE product=NEW.product_id AND branch=NEW.store_id
   AND ends_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT sum(fixed_left),sum(on_hand),sum(remaining),count(*) FILTER (WHERE remaining>0),count(*),
   min(code) FILTER (WHERE remaining>0)
   INTO separate_left,old_total,available,usable,codes,selected_code
   FROM private.size_balances WHERE run=r.operation;
 IF separate_left IS NULL THEN RETURN NULL; END IF;
 SELECT coalesce((stock_by_store->>NEW.store_id)::int,0) INTO resulting
   FROM public.products WHERE id=NEW.product_id;
 IF NEW.activity_type='transfer_out' THEN
   IF r.review OR NEW.quantity_delta>=0 OR -NEW.quantity_delta::bigint>available
      OR resulting IS DISTINCT FROM old_total+NEW.quantity_delta
      OR resulting<separate_left THEN
     RAISE EXCEPTION 'Short by % of product at the sending warehouse',
       greatest(1,-NEW.quantity_delta::bigint-available) USING ERRCODE='23514';
   END IF;
   IF available=-NEW.quantity_delta::bigint THEN
     UPDATE private.size_balances SET on_hand=on_hand-remaining,remaining=0 WHERE run=r.operation;
   ELSIF usable=1 THEN
     UPDATE private.size_balances SET on_hand=on_hand+NEW.quantity_delta,
       remaining=remaining+NEW.quantity_delta WHERE run=r.operation AND code=selected_code;
   ELSE
     UPDATE private.size_counts SET review=true WHERE operation=r.operation;
   END IF;
 ELSIF NOT r.review AND codes=1 AND NEW.quantity_delta>0 AND resulting=old_total+NEW.quantity_delta THEN
   UPDATE private.size_balances SET on_hand=on_hand+NEW.quantity_delta,
     remaining=greatest(0,on_hand+NEW.quantity_delta-fixed_left) WHERE run=r.operation;
 ELSE
   UPDATE private.size_counts SET review=true WHERE operation=r.operation;
 END IF;
 RETURN NULL;
END $fn$;
REVOKE ALL ON FUNCTION private.track_regular_transfer() FROM PUBLIC,anon,authenticated,service_role;

CREATE CONSTRAINT TRIGGER size_transfer_line AFTER INSERT ON public.item_activity_logs
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
 WHEN (NEW.activity_type IN ('transfer_out','transfer_in') AND NEW.quantity_delta<>0)
 EXECUTE FUNCTION private.track_regular_transfer();
