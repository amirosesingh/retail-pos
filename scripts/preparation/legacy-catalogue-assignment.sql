-- Schema only. The application owns each authorized review and assignment.
CREATE INDEX IF NOT EXISTS products_unassigned_archive_review_idx ON public.products(id)
 WHERE owner_store_id IS NULL AND is_archived IS TRUE AND deleted_at IS NULL AND stock_quantity=0;

CREATE OR REPLACE FUNCTION private.legacy_catalogue_candidates(p_branch text,p_after uuid,p_ids uuid[],p_limit integer)
RETURNS TABLE(product_id uuid, name text, sku text, evidence text, purchases integer, sales integer)
LANGUAGE sql STABLE SET search_path='' AS $fn$
 SELECT p.id,p.name,p.sku,
   encode(sha256(convert_to(jsonb_build_array(location.id,location.group_id,to_jsonb(p),purchase.ids,sale.ids)::text,'UTF8')),'hex'),
   cardinality(purchase.ids),cardinality(sale.ids)
 FROM public.products p
 JOIN public.stores location ON location.id=p_branch
 CROSS JOIN LATERAL (
  SELECT array_agg(DISTINCT o.id ORDER BY o.id) AS ids,
   bool_and(o.store_id IS NOT DISTINCT FROM p_branch) AS one_branch
  FROM public.purchase_order_items i JOIN public.purchase_orders o ON o.id=i.po_id
  WHERE i.product_id=p.id AND i.quantity_received>0 AND o.status='posted'
 ) purchase
 CROSS JOIN LATERAL (
  SELECT array_agg(DISTINCT s.id ORDER BY s.id) AS ids,
   bool_and(s.store_id IS NOT DISTINCT FROM p_branch) AS one_branch
  FROM public.sale_items i JOIN public.sales s ON s.id=i.sale_id
  WHERE i.product_id=p.id AND i.quantity>0 AND i.is_return IS NOT TRUE
 ) sale
 WHERE (p_after IS NULL OR p.id>p_after) AND (p_ids IS NULL OR p.id=ANY(p_ids))
  AND p.owner_store_id IS NULL AND p.is_archived IS TRUE AND p.deleted_at IS NULL AND p.stock_quantity=0
  AND jsonb_typeof(p.stock_by_store)='object'
  AND NOT EXISTS(SELECT 1 FROM jsonb_each_text(CASE WHEN jsonb_typeof(p.stock_by_store)='object' THEN p.stock_by_store ELSE '{}'::jsonb END) q
   WHERE CASE WHEN q.value ~ '^-?[0-9]+([.][0-9]+)?$' THEN q.value::numeric<>0 ELSE true END)
  AND purchase.one_branch AND sale.one_branch
  AND NOT EXISTS(SELECT 1 FROM public.verified_purchase_catalogue_receipts r WHERE r.product_id=p.id)
  AND NOT EXISTS(SELECT 1 FROM public.stock_delta_applied a WHERE a.product_id=p.id AND a.store_id IS DISTINCT FROM p_branch)
  AND NOT EXISTS(SELECT 1 FROM public.stock_transfer_items i JOIN public.stock_transfers t ON t.id=i.transfer_id
   WHERE i.product_id=p.id AND t.status NOT IN ('cancelled','rejected')
    AND (t.from_store_id IS DISTINCT FROM p_branch OR t.to_store_id IS DISTINCT FROM p_branch))
 ORDER BY p.id LIMIT p_limit;
$fn$;
REVOKE ALL ON FUNCTION private.legacy_catalogue_candidates(text,uuid,uuid[],integer) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.pos_legacy_catalogue_assignment(
 p_actor uuid,p_branch text,p_operation uuid DEFAULT NULL,p_plan jsonb DEFAULT NULL,p_after uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 staff public.app_users%ROWTYPE;
 receipt public.audit_logs%ROWTYPE;
 review_limit constant integer:=40;
 requested uuid[];
 valid_plan jsonb;
 before_rows jsonb;
 after_rows jsonb;
 preview jsonb;
 changed integer;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' OR p_branch IS NULL OR length(p_branch) NOT BETWEEN 1 AND 128
 THEN RAISE EXCEPTION 'CATALOGUE_ASSIGNMENT_FORBIDDEN' USING ERRCODE='42501'; END IF;
 SELECT * INTO staff FROM public.app_users
 WHERE id=p_actor AND is_active IS TRUE AND (role::text='admin' OR role_slug='admin')
  AND (nullif(btrim(store_id),'') IS NULL OR store_id=p_branch) FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CATALOGUE_ASSIGNMENT_FORBIDDEN' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public.stores
 WHERE id=p_branch AND is_active IS TRUE AND archived_at IS NULL AND deleted_at IS NULL FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CATALOGUE_ASSIGNMENT_FORBIDDEN' USING ERRCODE='42501'; END IF;

 IF p_operation IS NULL AND p_plan IS NULL THEN
  SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY c.product_id),'[]'::jsonb) INTO preview
   FROM private.legacy_catalogue_candidates(p_branch,p_after,NULL,review_limit+1) c;
  RETURN jsonb_build_object('branchId',p_branch,'candidates',preview-review_limit,
   'next',CASE WHEN jsonb_array_length(preview)>review_limit THEN preview->(review_limit-1)->>'product_id' END);
 END IF;

 IF p_operation IS NULL OR p_after IS NOT NULL OR jsonb_typeof(p_plan) IS DISTINCT FROM 'array'
  OR jsonb_array_length(p_plan) NOT BETWEEN 1 AND review_limit THEN RAISE EXCEPTION 'CATALOGUE_ASSIGNMENT_INVALID'; END IF;
 IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_plan) v
  WHERE jsonb_typeof(v) IS DISTINCT FROM 'object'
   OR (v->>'product_id') IS NULL OR (v->>'evidence') IS NULL OR (v->>'evidence') !~ '^[0-9a-f]{64}$')
 THEN RAISE EXCEPTION 'CATALOGUE_ASSIGNMENT_INVALID'; END IF;
 SELECT array_agg(r.product_id ORDER BY r.product_id),
  jsonb_agg(jsonb_build_object('product_id',r.product_id,'evidence',r.evidence) ORDER BY r.product_id)
 INTO requested,valid_plan FROM jsonb_to_recordset(p_plan) r(product_id uuid,evidence text);
 IF (SELECT count(DISTINCT v) FROM unnest(requested) v)<>cardinality(requested)
 THEN RAISE EXCEPTION 'CATALOGUE_ASSIGNMENT_INVALID'; END IF;

 IF NOT pg_try_advisory_xact_lock(hashtextextended('catalogue-assignment:'||p_operation::text,0))
 THEN RAISE EXCEPTION 'CATALOGUE_ASSIGNMENT_BUSY' USING ERRCODE='55P03'; END IF;
 SELECT * INTO receipt FROM public.audit_logs WHERE id=p_operation;
 IF FOUND THEN
  IF receipt.action_name IS DISTINCT FROM 'legacy_catalogue_assignment' OR receipt.store_id IS DISTINCT FROM p_branch
   OR receipt.details->>'actor' IS DISTINCT FROM p_actor::text OR receipt.details->'plan' IS DISTINCT FROM valid_plan
  THEN RAISE EXCEPTION 'CATALOGUE_ASSIGNMENT_REPLAY_MISMATCH'; END IF;
  RETURN jsonb_build_object('branchId',p_branch,'operationId',p_operation,'assigned',cardinality(requested));
 END IF;

 PERFORM p.id FROM public.products p WHERE p.id=ANY(requested) ORDER BY p.id FOR UPDATE NOWAIT;
 SELECT jsonb_agg(jsonb_build_object('product_id',c.product_id,'evidence',c.evidence) ORDER BY c.product_id) INTO preview
  FROM private.legacy_catalogue_candidates(p_branch,NULL,requested,review_limit) c;
 IF preview IS DISTINCT FROM valid_plan THEN RAISE EXCEPTION 'CATALOGUE_ASSIGNMENT_REVIEW_CHANGED'; END IF;
 SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) INTO before_rows FROM public.products p WHERE p.id=ANY(requested);

 UPDATE public.products SET owner_store_id=p_branch,row_version=coalesce(row_version,0)+1 WHERE id=ANY(requested);
 GET DIAGNOSTICS changed=ROW_COUNT;
 SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) INTO after_rows FROM public.products p WHERE p.id=ANY(requested);

 IF changed<>cardinality(requested) OR EXISTS(
  SELECT 1 FROM jsonb_array_elements(before_rows) WITH ORDINALITY AS b(value,ord)
  JOIN jsonb_array_elements(after_rows) WITH ORDINALITY AS a(value,ord) USING (ord)
  WHERE a.value->>'owner_store_id' IS DISTINCT FROM p_branch
   OR (a.value->>'row_version')::numeric IS DISTINCT FROM coalesce((b.value->>'row_version')::numeric,0)+1
   OR (a.value-ARRAY['owner_store_id','row_version','updated_at']) IS DISTINCT FROM
      (b.value-ARRAY['owner_store_id','row_version','updated_at'])
 )
 THEN RAISE EXCEPTION 'CATALOGUE_ASSIGNMENT_UNEXPECTED_CHANGE'; END IF;

 INSERT INTO public.audit_logs(id,user_name,user_id,action_category,action_name,target_module,details,store_id,action,entity,before_state,after_state)
 VALUES(p_operation,staff.full_name,staff.user_id,'inventory','legacy_catalogue_assignment','inventory',
  jsonb_build_object('actor',p_actor,'plan',valid_plan,'assigned',changed),p_branch,'assign','products',
  jsonb_build_object('ownerStoreId',NULL),jsonb_build_object('ownerStoreId',p_branch));
 RETURN jsonb_build_object('branchId',p_branch,'operationId',p_operation,'assigned',changed);
END $fn$;
REVOKE ALL ON FUNCTION public.pos_legacy_catalogue_assignment(uuid,text,uuid,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pos_legacy_catalogue_assignment(uuid,text,uuid,jsonb,uuid) TO service_role;

