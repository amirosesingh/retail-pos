-- Recover the committed Before/After of an existing activity row through its
-- matching immutable receipt and captured effect. This is transaction evidence
-- for the recorded activity report. It grants no historical time or coverage.
CREATE OR REPLACE FUNCTION public.pos_stock_history_receipted_activity(p_actor text,p_terminal text,p_branch text,p_ids uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
 PERFORM private.stock_history_authorize_read(p_actor,p_terminal,p_branch,false);
 IF p_ids IS NULL OR array_ndims(p_ids) IS DISTINCT FROM 1 OR cardinality(p_ids) NOT BETWEEN 1 AND 500
  OR array_position(p_ids,NULL::uuid) IS NOT NULL
 THEN RAISE EXCEPTION 'STOCK_HISTORY_ACTIVITY_INVALID'; END IF;
 RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id',a.id,'productId',a.product_id,'branchId',a.store_id,
   'recordedActivityAt',to_char(a.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US')||'0Z',
   'delta',a.quantity_delta,'before',e.previous_quantity,'after',e.next_quantity) ORDER BY a.id),'[]'::jsonb)
  FROM public.item_activity_logs a
  JOIN public.stock_delta_applied d ON (d.movement_id,d.product_id,d.store_id,d.delta)=(a.id,a.product_id,a.store_id,a.quantity_delta)
  JOIN private.stock_history_source_receipts r ON (r.movement_id,r.product_id,r.store_id,r.quantity_delta)=(d.movement_id,d.product_id,d.store_id,d.delta)
  JOIN private.stock_history_effect_sources s ON s.movement_id=r.movement_id
  JOIN private.stock_history_accepted_effects e ON (e.id,e.transaction_id,e.product_id,e.store_id,e.quantity_delta)
   =(s.effect_id,r.transaction_id,r.product_id,r.store_id,r.quantity_delta)
  WHERE a.id=ANY(p_ids) AND a.store_id COLLATE "C"=p_branch AND a.quantity_delta<>0 AND e.operation='UPDATE'
   AND isfinite(a.created_at) AND (a.stock_before IS NULL OR a.stock_before=e.previous_quantity)
   AND (a.stock_after IS NULL OR a.stock_after=e.next_quantity)
   AND e.previous_quantity BETWEEN -2147483648 AND 2147483647 AND e.next_quantity BETWEEN -2147483648 AND 2147483647);
END $fn$;
REVOKE ALL ON FUNCTION public.pos_stock_history_receipted_activity(text,text,text,uuid[]) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pos_stock_history_receipted_activity(text,text,text,uuid[]) TO service_role;
