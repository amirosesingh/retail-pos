-- The reviewed migration runner owns the transaction. A new fenced opening
-- can record the existing catalogue cost at its exact cutoff. Older openings
-- and subsequent dates require their own evidence.
CREATE TABLE IF NOT EXISTS private.stock_history_opening_costs(
 baseline_id uuid NOT NULL REFERENCES public.stock_history_baselines(id),
 product_id uuid NOT NULL,
 unit_cost numeric NOT NULL CHECK(unit_cost>0 AND unit_cost<1e19 AND scale(unit_cost)<=12),
 PRIMARY KEY(baseline_id,product_id)
);
ALTER TABLE private.stock_history_opening_costs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.stock_history_opening_costs FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE TRIGGER stock_history_opening_costs_immutable BEFORE UPDATE OR DELETE ON private.stock_history_opening_costs
 FOR EACH ROW EXECUTE FUNCTION private.stock_history_immutable();
CREATE OR REPLACE TRIGGER stock_history_opening_costs_no_truncate BEFORE TRUNCATE ON private.stock_history_opening_costs
 FOR EACH STATEMENT EXECUTE FUNCTION private.stock_history_immutable();

DO $install$
DECLARE
 signature regprocedure:='public.pos_stock_history_activate_rollout(text,text,text,text,uuid,jsonb)'::regprocedure;
 body text;
 definition text;
 normalized text;
 reviewed_bodies text[]:=ARRAY['be4c81530a6ddf7879ac344b08e0ec7d','d82d7305a4ecb69affa7912677de9017'];
 lock_rows text:=$lock$ IF candidate->'ready' IS DISTINCT FROM 'true'::jsonb
  AND candidate->'reasons' IS DISTINCT FROM '["UNVALIDATED_STOCK_EFFECTS"]'::jsonb
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_SOURCE_CHANGED'; END IF;
 PERFORM p.id FROM public.products p JOIN jsonb_array_elements(candidate->'pairs') item
  ON p.id=(item->>'id')::uuid ORDER BY p.id FOR SHARE OF p NOWAIT;
$lock$;
 record_costs text:=$record$ INSERT INTO private.stock_history_opening_costs(baseline_id,product_id,unit_cost)
 SELECT o.baseline_id,o.product_id,p.cost_price FROM public.stock_history_openings o
 JOIN public.products p ON p.id=o.product_id WHERE (o.baseline_id,o.store_id)=(p_id,p_branch)
  AND p.cost_price>0 AND p.cost_price<1e19 AND scale(p.cost_price)<=12;
$record$;
 next_body text;
BEGIN
 SELECT prosrc,pg_get_functiondef(oid) INTO STRICT body,definition FROM pg_proc WHERE oid=signature;
 normalized:=replace(body,E'\r\n',E'\n');
 IF NOT md5(normalized)=ANY(reviewed_bodies) THEN
  IF md5(replace(replace(normalized,lock_rows,''),record_costs,''))=ANY(reviewed_bodies)
   AND position(lock_rows||' activated_at:=clock_timestamp();' IN normalized)>0
   AND position(record_costs||' INSERT INTO public.stock_history_heads' IN normalized)>0 THEN RETURN; END IF;
  RAISE EXCEPTION 'STOCK_HISTORY_OPENING_COST_DEPENDENCY_CHANGED';
 END IF;
 next_body:=replace(normalized,' activated_at:=clock_timestamp();',lock_rows||' activated_at:=clock_timestamp();');
 next_body:=replace(next_body,' INSERT INTO public.stock_history_heads',record_costs||' INSERT INTO public.stock_history_heads');
 EXECUTE replace(definition,body,next_body);
END $install$;

CREATE OR REPLACE FUNCTION public.pos_stock_history_opening_costs(p_actor text,p_terminal text,p_branch text,p_cutoff text,p_products uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
 PERFORM private.stock_history_authorize_read(p_actor,p_terminal,p_branch,false);
 IF NOT EXISTS(SELECT FROM public.app_users a WHERE a.user_id=p_actor AND a.is_active IS TRUE
  AND (a.role::text='admin' OR a.role_slug='admin' OR a.permissions->'can_view_cost_margin'='true'::jsonb))
 THEN RAISE EXCEPTION 'STOCK_HISTORY_COST_PERMISSION_DENIED' USING ERRCODE='42501'; END IF;
 IF private.stock_history_ticks(p_cutoff) IS NULL OR p_products IS NULL OR array_ndims(p_products) IS DISTINCT FROM 1
  OR cardinality(p_products) NOT BETWEEN 1 AND 500 OR array_position(p_products,NULL::uuid) IS NOT NULL
 THEN RAISE EXCEPTION 'STOCK_HISTORY_COST_REQUEST_INVALID'; END IF;
 RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('productId',o.product_id,'unitCost',c.unit_cost::text,
   'stockCost',(o.quantity*c.unit_cost)::text) ORDER BY o.product_id),'[]'::jsonb)
  FROM public.stock_history_heads h
  JOIN public.stock_history_baselines b ON (b.id,b.store_id)=(h.baseline_id,h.store_id)
  JOIN public.stock_history_openings o ON (o.baseline_id,o.store_id)=(b.id,b.store_id)
  JOIN private.stock_history_opening_costs c ON (c.baseline_id,c.product_id)=(o.baseline_id,o.product_id)
  WHERE h.store_id=p_branch AND b.cutoff_at_raw=p_cutoff AND b.opening_kind='system_snapshot'
   AND b.verification_state='verified' AND o.product_id=ANY(p_products));
END $fn$;
REVOKE ALL ON FUNCTION public.pos_stock_history_opening_costs(text,text,text,text,uuid[]) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pos_stock_history_opening_costs(text,text,text,text,uuid[]) TO service_role;
