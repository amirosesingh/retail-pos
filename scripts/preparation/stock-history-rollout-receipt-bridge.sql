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
 patched:=replace(body,' evidence jsonb;',' evidence jsonb; legacy_sources jsonb;');
 patched:=replace(patched,
  $old$ IF candidate->'ready' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'STOCK_CUTOVER_SOURCE_CHANGED'; END IF;$old$, '');
 patched:=replace(patched,' cutoff_raw:=private.stock_history_cutover_utc(activated_at);',$new$
 legacy_sources:=private.stock_history_first_opening_legacy_sources(p_branch,activated_at,candidate->'pairs');
 IF jsonb_array_length(legacy_sources)::bigint IS DISTINCT FROM (candidate#>>'{source,capture,unvalidatedEffects}')::bigint
  OR (candidate->'ready' IS DISTINCT FROM 'true'::jsonb AND (
   candidate->'reasons' IS DISTINCT FROM '["UNVALIDATED_STOCK_EFFECTS"]'::jsonb OR jsonb_array_length(legacy_sources)=0
  )) THEN
  RAISE EXCEPTION 'STOCK_CUTOVER_SOURCE_CHANGED';
 END IF;
 cutoff_raw:=private.stock_history_cutover_utc(activated_at);$new$);
 patched:=replace(patched,' INSERT INTO public.stock_history_baselines',$new$
 IF jsonb_array_length(legacy_sources)>0 THEN
  evidence:=evidence||jsonb_build_object('legacySourceReceipts',legacy_sources);
 END IF;
 INSERT INTO public.stock_history_baselines$new$);
 patched:=replace(patched,$old$  OR after_candidate->'ready' IS DISTINCT FROM 'true'::jsonb$old$,$new$
  OR (after_candidate->'reasons') IS DISTINCT FROM (candidate->'reasons')
  OR private.stock_history_first_opening_legacy_sources(p_branch,activated_at,after_candidate->'pairs') IS DISTINCT FROM legacy_sources$new$);
 patched:=replace(patched,' INSERT INTO public.stock_history_heads',$new$
 -- This links an accepted effect to the current opening only. It never
 -- creates a historic movement, an author signature, or earlier coverage.
 INSERT INTO private.stock_history_effect_coverage(effect_id,baseline_id)
 SELECT (source->>'effectId')::uuid,p_id FROM jsonb_array_elements(legacy_sources) source;
 GET DIAGNOSTICS inserted=ROW_COUNT;
 IF inserted<>jsonb_array_length(legacy_sources) THEN RAISE EXCEPTION 'STOCK_CUTOVER_SOURCE_CHANGED'; END IF;
 INSERT INTO public.stock_history_heads$new$);
 EXECUTE replace(definition,body,patched);
END $upgrade$;
