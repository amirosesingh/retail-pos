-- The migration runner owns the transaction. Record legacy effect coverage
-- only within the existing authorized, all-writer-fenced opening transaction.
CREATE FUNCTION private.stock_history_first_opening_legacy_sources(
 p_branch text,p_cutoff timestamptz,p_pairs jsonb
) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $fn$
 SELECT COALESCE(jsonb_agg(jsonb_build_object('effectId',e.id,'receiptId',r.movement_id)
   ORDER BY e.id),'[]'::jsonb)
 FROM private.stock_history_accepted_effects e
 JOIN private.stock_history_effect_sources s ON s.effect_id=e.id
 JOIN private.stock_history_source_receipts r ON r.movement_id=s.movement_id
  AND (r.transaction_id,r.product_id,r.store_id,r.quantity_delta)=(e.transaction_id,e.product_id,e.store_id,e.quantity_delta)
 JOIN public.stock_delta_applied a ON (a.movement_id,a.product_id,a.store_id,a.delta)=(r.movement_id,e.product_id,e.store_id,e.quantity_delta)
 WHERE e.store_id=p_branch AND e.operation='UPDATE' AND e.quantity_delta<>0
  AND e.accepted_at<=p_cutoff AND r.accepted_at<=p_cutoff
  AND EXISTS(SELECT FROM jsonb_array_elements(p_pairs) pair WHERE pair->>'id'=e.product_id::text)
  AND NOT EXISTS(SELECT FROM private.stock_history_effect_coverage c WHERE c.effect_id=e.id)
  AND (SELECT count(*) FROM private.stock_history_source_receipts other
   WHERE (other.transaction_id,other.product_id,other.store_id,other.quantity_delta)=(e.transaction_id,e.product_id,e.store_id,e.quantity_delta))=1
  AND (SELECT count(*) FROM private.stock_history_accepted_effects other
   WHERE (other.transaction_id,other.product_id,other.store_id,other.quantity_delta)=(e.transaction_id,e.product_id,e.store_id,e.quantity_delta))=1;
$fn$;
REVOKE ALL ON FUNCTION private.stock_history_first_opening_legacy_sources(text,timestamptz,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- An enrolled existing shop can start at the fenced current balance even when
-- older effects have no original movement receipt. Prove the captured central
-- quantity chain through the snapshot and link those effects only to its opening.
-- A missing or ambiguous link inside that chain keeps the opening on hold.
CREATE FUNCTION private.stock_history_first_opening_snapshot_effects(
 p_branch text,p_cutoff timestamptz,p_pairs jsonb,p_legacy_sources jsonb
) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $fn$
 WITH legacy_ids AS MATERIALIZED (
  SELECT (r->>'effectId')::uuid id FROM jsonb_array_elements(p_legacy_sources) r
 ), uncovered AS MATERIALIZED (
  SELECT e.id,e.product_id,e.accepted_at,e.operation,e.previous_quantity,e.next_quantity
  FROM private.stock_history_accepted_effects e
  WHERE e.store_id=p_branch AND e.accepted_at<=p_cutoff
   AND NOT EXISTS(SELECT FROM private.stock_history_effect_coverage c WHERE c.effect_id=e.id)
   AND NOT EXISTS(SELECT FROM legacy_ids r WHERE r.id=e.id)
  LIMIT 10001
 ), starts AS MATERIALIZED (
  SELECT product_id,min(accepted_at) first_at FROM uncovered GROUP BY product_id
 ), snapshot AS MATERIALIZED (
  SELECT (pair->>'id')::uuid product_id,(pair->>'quantity')::numeric quantity
  FROM jsonb_array_elements(p_pairs) pair
 ), captured AS MATERIALIZED (
  SELECT e.id,e.product_id,e.accepted_at,e.operation,e.previous_quantity,e.next_quantity
  FROM starts s JOIN private.stock_history_accepted_effects e ON e.product_id=s.product_id
   AND e.store_id=p_branch AND e.accepted_at>=s.first_at AND e.accepted_at<=p_cutoff
  LIMIT 20001
 ), sequence AS MATERIALIZED (
  SELECT e.*,
   lag(accepted_at) OVER product_chain prior_at,
   lag(next_quantity) OVER product_chain prior_quantity,
   row_number() OVER(PARTITION BY product_id ORDER BY accepted_at DESC,id DESC) tail
  FROM captured e
  WINDOW product_chain AS (PARTITION BY product_id ORDER BY accepted_at,id)
 )
 SELECT CASE WHEN (SELECT count(*) FROM uncovered)<=10000 AND (SELECT count(*) FROM captured)<=20000
   AND NOT EXISTS(SELECT FROM sequence e LEFT JOIN snapshot s USING(product_id)
    WHERE e.operation NOT IN('INSERT','UPDATE') OR (e.operation='INSERT' AND (e.prior_at IS NOT NULL OR e.previous_quantity<>0))
     OR (e.prior_at IS NOT NULL AND (e.prior_at>=e.accepted_at OR e.prior_quantity IS DISTINCT FROM e.previous_quantity))
     OR (e.tail=1 AND s.quantity IS DISTINCT FROM e.next_quantity))
 THEN COALESCE((SELECT jsonb_agg(jsonb_build_object('effectId',id,'before',previous_quantity::text,
   'after',next_quantity::text,'productId',product_id) ORDER BY id) FROM uncovered),'[]'::jsonb) END;
$fn$;
REVOKE ALL ON FUNCTION private.stock_history_first_opening_snapshot_effects(text,timestamptz,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Preserve the installed activation's lease, source, stock-key, writer,
-- cutoff, permission and replay checks. Reject unknown installed definitions.
DO $upgrade$
DECLARE
 signature regprocedure:='public.pos_stock_history_activate_rollout(text,text,text,text,uuid,jsonb)'::regprocedure;
 body text;
 definition text;
 patched text;
BEGIN
 SELECT prosrc,pg_get_functiondef(oid) INTO STRICT body,definition FROM pg_proc WHERE oid=signature;
 IF md5(replace(body,E'\r\n',E'\n'))<>'36cdd7315471afd6d0f49718d6ce27ee' THEN
  RAISE EXCEPTION 'STOCK_CUTOVER_ROLLOUT_DEPENDENCY_CHANGED';
 END IF;
 patched:=replace(body,' evidence jsonb;',' evidence jsonb; legacy_sources jsonb; snapshot_effects jsonb:=''[]''::jsonb;');
 patched:=replace(patched,
  $old$ IF candidate->'ready' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'STOCK_CUTOVER_SOURCE_CHANGED'; END IF;$old$, '');
 patched:=replace(patched,' cutoff_raw:=private.stock_history_cutover_utc(activated_at);',$new$
 legacy_sources:=private.stock_history_first_opening_legacy_sources(p_branch,activated_at,candidate->'pairs');
 IF jsonb_typeof(to_jsonb(gate)->'existing_shop_proof')='object'
  AND candidate->'reasons'='["UNVALIDATED_STOCK_EFFECTS"]'::jsonb
  AND jsonb_array_length(legacy_sources)<(candidate#>>'{source,capture,unvalidatedEffects}')::bigint THEN
  snapshot_effects:=private.stock_history_first_opening_snapshot_effects(p_branch,activated_at,candidate->'pairs',legacy_sources);
 END IF;
 IF jsonb_array_length(legacy_sources||snapshot_effects)::bigint IS DISTINCT FROM (candidate#>>'{source,capture,unvalidatedEffects}')::bigint
  OR (candidate->'ready' IS DISTINCT FROM 'true'::jsonb AND (
   candidate->'reasons' IS DISTINCT FROM '["UNVALIDATED_STOCK_EFFECTS"]'::jsonb OR jsonb_array_length(legacy_sources||snapshot_effects)=0
  )) THEN
  RAISE EXCEPTION 'STOCK_CUTOVER_SOURCE_CHANGED';
 END IF;
 cutoff_raw:=private.stock_history_cutover_utc(activated_at);$new$);
 patched:=replace(patched,' INSERT INTO public.stock_history_baselines',$new$
 IF jsonb_array_length(legacy_sources)>0 THEN
  evidence:=evidence||jsonb_build_object('legacySourceReceipts',legacy_sources);
 END IF;
 IF jsonb_array_length(snapshot_effects)>0 THEN
  evidence:=evidence||jsonb_build_object('openingSnapshotOnlyEffects',jsonb_build_object(
   'count',jsonb_array_length(snapshot_effects),'sha256',encode(sha256(convert_to(snapshot_effects::text,'UTF8')),'hex')));
 END IF;
 INSERT INTO public.stock_history_baselines$new$);
 patched:=replace(patched,$old$  OR after_candidate->'ready' IS DISTINCT FROM 'true'::jsonb$old$,$new$
  OR (after_candidate->'reasons') IS DISTINCT FROM (candidate->'reasons')
  OR private.stock_history_first_opening_legacy_sources(p_branch,activated_at,after_candidate->'pairs') IS DISTINCT FROM legacy_sources
  OR (jsonb_array_length(snapshot_effects)>0 AND private.stock_history_first_opening_snapshot_effects(
   p_branch,activated_at,after_candidate->'pairs',legacy_sources) IS DISTINCT FROM snapshot_effects)$new$);
 patched:=replace(patched,' INSERT INTO public.stock_history_heads',$new$
 -- This links an accepted effect to the current opening only. It never
 -- creates a historic movement, an author signature, or earlier coverage.
 INSERT INTO private.stock_history_effect_coverage(effect_id,baseline_id)
 SELECT (source->>'effectId')::uuid,p_id FROM jsonb_array_elements(legacy_sources||snapshot_effects) source;
 GET DIAGNOSTICS inserted=ROW_COUNT;
 IF inserted<>jsonb_array_length(legacy_sources||snapshot_effects) THEN RAISE EXCEPTION 'STOCK_CUTOVER_SOURCE_CHANGED'; END IF;
 INSERT INTO public.stock_history_heads$new$);
 EXECUTE replace(definition,body,patched);
END $upgrade$;
