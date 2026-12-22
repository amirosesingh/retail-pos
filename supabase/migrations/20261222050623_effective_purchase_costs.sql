-- Application-owned, append-only reporting decisions. No existing records are changed.
-- The migration runner owns the transaction.
CREATE TABLE private.purchase_cost_decisions (
 operation_id uuid PRIMARY KEY, actor uuid NOT NULL, branch text NOT NULL,
 submitted jsonb NOT NULL, preview jsonb NOT NULL, recorded_at timestamptz NOT NULL
);
CREATE TABLE private.purchase_cost_periods (
 revision bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 operation_id uuid NOT NULL REFERENCES private.purchase_cost_decisions(operation_id),
 product_id uuid NOT NULL, branch text NOT NULL, starts timestamptz NOT NULL,
 ends timestamptz NOT NULL, cost numeric NOT NULL CHECK(cost>0 AND cost<'Infinity'::numeric),
 UNIQUE(operation_id,product_id), CHECK(ends>starts)
);
CREATE INDEX purchase_cost_windows ON private.purchase_cost_periods(product_id,branch,starts);
ALTER TABLE private.purchase_cost_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.purchase_cost_periods ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.purchase_cost_decisions,private.purchase_cost_periods
 FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON private.purchase_cost_periods TO authenticated;
CREATE POLICY read_visible_cost_periods ON private.purchase_cost_periods FOR SELECT TO authenticated USING (
 (SELECT public.has_perm('can_view_cost_margin')) AND public.user_has_store_access(branch)
 AND EXISTS(SELECT 1 FROM public.products p WHERE p.id=product_id AND p.deleted_at IS NULL)
);

-- Preserve the existing first-cost projection for older clients. Newer corrections
-- have precedence only within their own half-open interval and authorized shop.
CREATE OR REPLACE FUNCTION public.initial_purchase_cost(p public.products)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN nullif(coalesce((SELECT jsonb_build_object('cost',e.unit_cost,'from',e.started_at,'until',e.recorded_at)
 FROM private.product_first_costs e WHERE e.product_id=p.id AND e.unit_cost IS NOT NULL),'{}'::jsonb)
 || coalesce((SELECT jsonb_build_object('periods',jsonb_agg(jsonb_build_object(
 'branch',w.branch,'from',w.starts,'until',w.ends,'cost',w.cost) ORDER BY w.revision DESC))
 FROM private.purchase_cost_periods w WHERE w.product_id=p.id HAVING count(*)>0),'{}'::jsonb),'{}'::jsonb);

-- Preview and commit share validation. Commit locks products in UUID order, rechecks
-- the entire preview and records the decision and its effects in one transaction.
CREATE FUNCTION public.review_purchase_costs(p_branch text,p_request jsonb,p_operation uuid DEFAULT NULL,
 p_expected jsonb DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog SET timezone='UTC' AS $fn$
DECLARE
 actor_id uuid := auth.uid();
 site public.stores;
 saved private.purchase_cost_decisions;
 product public.products;
 item jsonb; plan jsonb := '[]'::jsonb; row_plan jsonb;
 pid uuid; proposed numeric; regular numeric; choice text; start_at timestamptz;
 cutoff timestamptz; origin text; received timestamptz; prior numeric; next_edge timestamptz;
 first_change timestamptz; first_bill timestamptz; last_bill timestamptz; line_count bigint; lines_digest text; rev bigint;
 moment timestamptz := date_trunc('milliseconds',clock_timestamp());
BEGIN
 IF actor_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.app_users a
   WHERE a.auth_user_id=actor_id AND a.is_active AND (a.role::text='admin' OR a.role_slug='admin')
     AND (nullif(a.store_id,'') IS NULL OR a.store_id=p_branch) AND a.user_id=p_request->>'staff')
   OR public.is_staff_now() IS NOT TRUE OR public.user_has_store_access(p_branch) IS NOT TRUE
   OR public.has_perm('can_view_inventory') IS NOT TRUE OR public.has_perm('can_view_cost_margin') IS NOT TRUE
   OR public.has_perm('can_view_sales_reports') IS NOT TRUE
   OR public.has_perm('can_edit_product_price') IS NOT TRUE OR public.has_perm('can_bulk_edit_products') IS NOT TRUE
 THEN RAISE EXCEPTION 'Sign in online as an authorized branch administrator.' USING ERRCODE='42501'; END IF;
 SELECT * INTO site FROM public.stores WHERE id=p_branch AND is_active AND deleted_at IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'Select an active branch.'; END IF;
 IF (p_operation IS NULL)<>(p_expected IS NULL)
   OR jsonb_typeof(p_request->'items') IS DISTINCT FROM 'array'
   OR jsonb_array_length(p_request->'items') NOT BETWEEN 1 AND 100
   OR (SELECT count(DISTINCT (v->>'id')::uuid) FROM jsonb_array_elements(p_request->'items') v)
      <>jsonb_array_length(p_request->'items')
 THEN RAISE EXCEPTION 'Review distinct products in groups of up to 100.'; END IF;
 IF p_operation IS NOT NULL THEN
   PERFORM pg_advisory_xact_lock(hashtextextended(p_operation::text,0));
   SELECT * INTO saved FROM private.purchase_cost_decisions WHERE operation_id=p_operation;
   IF FOUND THEN
     IF saved.actor<>actor_id OR saved.branch<>p_branch OR saved.submitted<>p_request OR saved.preview<>p_expected
       THEN RAISE EXCEPTION 'This update belongs to a different review.'; END IF;
     RETURN jsonb_build_object('operation',p_operation,'plan',saved.preview);
   END IF;
 END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(p_request->'items') ORDER BY (value->>'id')::uuid LOOP
   pid:=(item->>'id')::uuid; proposed:=(item->>'next')::numeric;
   IF p_operation IS NOT NULL THEN
     SELECT * INTO product FROM public.products WHERE id=pid AND deleted_at IS NULL FOR UPDATE;
   ELSE
     SELECT * INTO product FROM public.products WHERE id=pid AND deleted_at IS NULL;
   END IF;
   IF NOT FOUND OR (public.product_available_in_catalogue(pid,p_branch) IS NOT TRUE
     AND NOT EXISTS(SELECT 1 FROM private.clearance_received_product_ids(ARRAY[p_branch]) x WHERE x=pid))
   THEN RAISE EXCEPTION 'Product unavailable in this branch.' USING ERRCODE='42501'; END IF;
   SELECT coalesce((SELECT (s.value->>'selling_price')::numeric FROM public.settings_scoped s
     WHERE s.key='product_price:'||pid::text AND ((s.scope='BRANCH' AND s.scope_id=p_branch)
      OR (s.scope='CLUSTER' AND s.scope_id=coalesce(nullif(site.group_id,''),'default')) OR s.scope='GLOBAL')
     ORDER BY CASE s.scope WHEN 'BRANCH' THEN 1 WHEN 'CLUSTER' THEN 2 ELSE 3 END LIMIT 1),product.selling_price)
   INTO regular;
   IF product.cost_price IS DISTINCT FROM (item->>'cost')::numeric OR regular IS DISTINCT FROM (item->>'price')::numeric
     OR proposed IS NULL OR proposed NOT BETWEEN 0.01 AND 999999999.99 OR proposed<>round(proposed,2)
     OR jsonb_typeof(item->'next') IS DISTINCT FROM 'number'
   THEN RAISE EXCEPTION 'Check the price and cost, then reopen the preview.'; END IF;
   choice:=p_request->>'mode';
   IF choice='default' THEN choice:=CASE WHEN product.cost_price>0 THEN 'now' ELSE 'missing' END; END IF;
   origin:=choice; start_at:=NULL; cutoff:=NULL; prior:=NULL;
   IF choice='first' THEN
     SELECT min(t.at_time) INTO received FROM (
       SELECT m.created_at AS at_time FROM public.item_activity_logs m
       JOIN public.stock_delta_applied d ON d.movement_id=m.id AND d.product_id=m.product_id
         AND d.store_id=m.store_id AND d.delta=m.quantity_delta
       WHERE m.product_id=pid AND m.store_id=p_branch AND m.activity_type='receive' AND m.quantity_delta>0
       UNION ALL
       SELECT h.posted_at FROM public.stock_transfers h JOIN public.stock_transfer_items l ON h.id=l.transfer_id
       WHERE l.product_id=pid AND h.to_store_id=p_branch AND h.status IN ('completed','completed_with_discrepancy')
         AND coalesce(l.quantity_verified,l.quantity_received,0)>0
     ) t;
     start_at:=coalesce(received,product.created_at);
     IF received IS NULL THEN origin:='created'; END IF;
   ELSIF choice='custom' THEN
     IF coalesce(p_request->>'at','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:00[.]000Z$'
       THEN RAISE EXCEPTION 'Choose a date and time in the branch clock.'; END IF;
     start_at:=(p_request->>'at')::timestamptz;
     IF start_at<product.created_at THEN start_at:=product.created_at; origin:='created'; END IF;
   ELSIF choice='missing' THEN
     IF NOT EXISTS(SELECT FROM private.product_first_costs e WHERE e.product_id=pid)
       AND NOT EXISTS(SELECT FROM public.sale_items i WHERE i.product_id=pid AND i.unit_cost>0 AND nullif(i.variant_code,'') IS NULL)
     THEN start_at:=product.created_at; ELSE origin:='now'; END IF;
   ELSIF choice IS DISTINCT FROM 'now' THEN RAISE EXCEPTION 'Choose when this change starts.';
   END IF;
   IF (choice IN ('first','custom') AND start_at IS NULL) OR start_at>=moment THEN
     RAISE EXCEPTION 'Check the product start date. Future cost dates are unavailable.'; END IF;
   start_at:=date_trunc('milliseconds',start_at);
   SELECT max(w.revision),min(w.starts) FILTER(WHERE w.starts>start_at) INTO rev,cutoff
     FROM private.purchase_cost_periods w WHERE w.product_id=pid AND w.branch=p_branch;
   IF choice IN ('first','custom') THEN
     -- Existing append-only product history covers supplier changes even without a sale.
     SELECT min(server_timestamp) INTO next_edge FROM public.change_history
       WHERE entity_type='products' AND entity_id=pid::text AND action='update'
         AND server_timestamp>start_at AND (old_value->'cost_price') IS DISTINCT FROM (new_value->'cost_price');
     -- Pre-upgrade receipts may be the only evidence of a later price change.
     SELECT i.unit_cost INTO prior FROM public.sale_items i JOIN public.sales s ON s.id=i.sale_id
       WHERE i.product_id=pid AND s.store_id=p_branch AND s.created_at>=start_at AND s.created_at<moment
         AND nullif(i.variant_code,'') IS NULL AND i.unit_cost>0 AND NOT s.is_refunded
       ORDER BY s.created_at,s.id,i.id LIMIT 1;
     SELECT min(s.created_at) INTO first_change FROM public.sale_items i JOIN public.sales s ON s.id=i.sale_id
       WHERE i.product_id=pid AND s.store_id=p_branch AND s.created_at>=start_at AND s.created_at<moment
         AND nullif(i.variant_code,'') IS NULL AND i.unit_cost>0 AND i.unit_cost<>prior AND NOT s.is_refunded;
     -- The private first-cost evidence also protects later prices when legacy
     -- change history was not retained.
     IF next_edge IS NULL THEN
       SELECT min(recorded_at) INTO next_edge FROM private.product_first_costs
         WHERE product_id=pid AND recorded_at>start_at AND unit_cost IS NOT NULL;
     END IF;
     cutoff:=date_trunc('milliseconds',least(cutoff,next_edge,first_change));
     IF cutoff<=start_at THEN RAISE EXCEPTION 'Conflicting saved costs. Choose a more precise start time.'; END IF;
   END IF;
   SELECT min(s.created_at),max(s.created_at),count(DISTINCT s.id),md5(string_agg(concat_ws('/',s.id,s.created_at,i.id,i.quantity,i.unit_cost,
     s.total_amount,s.tax_amount),',' ORDER BY i.id)) INTO first_bill,last_bill,line_count,lines_digest
     FROM public.sale_items i JOIN public.sales s ON s.id=i.sale_id
     WHERE i.product_id=pid AND s.store_id=p_branch AND s.created_at>=start_at AND s.created_at<coalesce(cutoff,moment)
       AND nullif(i.variant_code,'') IS NULL AND NOT s.is_refunded;
   row_plan:=jsonb_build_object('id',pid,'source',origin,'from',start_at,'until',cutoff,'bills',line_count,
     'firstBill',first_bill,'lastBill',last_bill,'revision',product.row_version::text,'history',rev::text,'digest',lines_digest,
     'keepCurrent',cutoff IS NOT NULL OR (prior IS NOT NULL AND product.cost_price>0 AND prior<>product.cost_price));
   plan:=plan||jsonb_build_array(row_plan);
 END LOOP;
 IF p_operation IS NULL THEN RETURN jsonb_build_object('plan',plan); END IF;
 IF plan IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'The data changed. Review again before saving.'; END IF;
 PERFORM set_config('pos.updated_by',p_request->>'staff',true);
 INSERT INTO private.purchase_cost_decisions VALUES(p_operation,actor_id,p_branch,p_request,plan,moment);
 FOR row_plan IN SELECT value FROM jsonb_array_elements(plan) LOOP
   pid:=(row_plan->>'id')::uuid;
   SELECT value INTO item FROM jsonb_array_elements(p_request->'items') WHERE (value->>'id')::uuid=pid;
   proposed:=(item->>'next')::numeric;
   IF row_plan->>'source' IN ('first','created','custom') THEN
     INSERT INTO private.purchase_cost_periods(operation_id,product_id,branch,starts,ends,cost)
       VALUES(p_operation,pid,p_branch,(row_plan->>'from')::timestamptz,coalesce((row_plan->>'until')::timestamptz,moment),proposed);
   END IF;
   IF NOT (row_plan->>'keepCurrent')::boolean AND proposed<>(item->>'cost')::numeric THEN
     -- Suppress the legacy automatic fill only when the operator chose an explicit window.
     IF (item->>'cost')::numeric<=0 AND row_plan->>'source'<>'missing' THEN
       INSERT INTO private.product_first_costs VALUES(pid,moment,moment,NULL) ON CONFLICT DO NOTHING;
     END IF;
     UPDATE public.products SET cost_price=proposed,updated_at=moment WHERE id=pid AND cost_price=(item->>'cost')::numeric;
     IF NOT FOUND THEN RAISE EXCEPTION 'Reopen Inventory and check the cost.'; END IF;
   END IF;
 END LOOP;
 RETURN jsonb_build_object('operation',p_operation,'plan',plan);
END $fn$;
REVOKE ALL ON FUNCTION public.review_purchase_costs(text,jsonb,uuid,jsonb) FROM PUBLIC,anon,service_role,authenticated;
GRANT EXECUTE ON FUNCTION public.review_purchase_costs(text,jsonb,uuid,jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
