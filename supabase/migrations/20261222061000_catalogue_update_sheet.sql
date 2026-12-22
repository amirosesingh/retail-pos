-- Existing products only. The migration runner owns the transaction.
CREATE TABLE private.catalogue_sheet_receipts (
  operation_id uuid PRIMARY KEY, actor uuid NOT NULL, branch text NOT NULL,
  submitted jsonb NOT NULL, preview jsonb NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.catalogue_sheet_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.catalogue_sheet_receipts FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.review_catalogue_sheet(p_branch text,p_request jsonb,
  p_operation uuid DEFAULT NULL,p_expected jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE
 actor uuid := auth.uid(); staff text := p_request->>'staff';
 local_price boolean := p_request->>'scope'='branch';
 shop public.stores; p public.products; receipt private.catalogue_sheet_receipts;
 entry jsonb; vals jsonb; field text; proposed jsonb; old jsonb; price_key text;
 prior jsonb; changes jsonb; plan jsonb := '[]'; item jsonb; code text;
 override_value jsonb; override_version integer; effective jsonb; prices jsonb;
 rel text; link text;
BEGIN
 IF actor IS NULL OR NOT EXISTS (SELECT FROM public.app_users a WHERE a.auth_user_id=actor
   AND a.user_id=staff AND a.is_active AND (a.role::text='admin' OR a.role_slug='admin')
   AND (nullif(a.store_id,'') IS NULL OR a.store_id=p_branch))
   OR public.is_staff_now() IS NOT TRUE OR public.user_has_store_access(p_branch) IS NOT TRUE
   OR public.has_perm('can_bulk_edit_products') IS NOT TRUE OR public.has_perm('can_view_inventory') IS NOT TRUE
 THEN RAISE EXCEPTION 'Catalogue updates require an authorized branch administrator.' USING ERRCODE='42501'; END IF;
 SELECT * INTO shop FROM public.stores WHERE id=p_branch AND is_active AND deleted_at IS NULL;
 IF NOT FOUND OR coalesce(p_request->>'scope','') NOT IN ('branch','shared')
   OR (p_operation IS NULL)<>(p_expected IS NULL)
   OR jsonb_typeof(p_request->'items') IS DISTINCT FROM 'array'
   OR jsonb_array_length(p_request->'items') NOT BETWEEN 1 AND 100
   OR (SELECT count(DISTINCT (i->>'id')::uuid) FROM jsonb_array_elements(p_request->'items') i)
      <>jsonb_array_length(p_request->'items')
 THEN RAISE EXCEPTION 'Review distinct products for one active branch, up to 100 at a time.'; END IF;
 IF p_operation IS NOT NULL THEN
   PERFORM pg_advisory_xact_lock(hashtextextended(p_operation::text,0));
   SELECT * INTO receipt FROM private.catalogue_sheet_receipts WHERE operation_id=p_operation;
   IF FOUND THEN
     IF receipt.actor<>actor OR receipt.branch<>p_branch OR receipt.submitted<>p_request OR receipt.preview<>p_expected
     THEN RAISE EXCEPTION 'Different catalogue review. Reopen Inventory.'; END IF;
     RETURN jsonb_build_object('operation',p_operation,'plan',receipt.preview);
   END IF;
 END IF;
 FOR entry IN SELECT value FROM jsonb_array_elements(p_request->'items') ORDER BY (value->>'id')::uuid LOOP
   link:='Row '||coalesce((entry->>'line')::integer::text,'?')||': ';
   IF p_operation IS NOT NULL THEN
     SELECT * INTO p FROM public.products WHERE id=(entry->>'id')::uuid AND deleted_at IS NULL FOR UPDATE;
   ELSE
     SELECT * INTO p FROM public.products WHERE id=(entry->>'id')::uuid AND deleted_at IS NULL;
   END IF;
   IF NOT FOUND OR (public.product_available_in_catalogue(p.id,p_branch) IS NOT TRUE
      AND NOT EXISTS(SELECT FROM private.clearance_received_product_ids(ARRAY[p_branch]) x WHERE x=p.id))
     THEN RAISE EXCEPTION '%product unavailable in this branch.',link USING ERRCODE='42501'; END IF;
   IF p.row_version::text IS DISTINCT FROM entry->>'revision' OR p.row_version IS NULL
     THEN RAISE EXCEPTION '%product changed. Refresh Inventory and check again.',link; END IF;
   vals:=entry->'values'; prior:='{}'; changes:='{}';
   IF jsonb_typeof(vals) IS DISTINCT FROM 'object' OR vals='{}' THEN RAISE EXCEPTION '%no fields.',link; END IF;
   price_key:='product_price:'||p.id::text;
   effective:='{}'; override_version:=NULL; override_value:=NULL;
   IF vals ?| ARRAY['price','ecom_price'] THEN
     IF p_operation IS NOT NULL THEN
       PERFORM 1 FROM public.settings_scoped s WHERE s.key=price_key AND s.scope='BRANCH' AND s.scope_id=p_branch FOR UPDATE;
     END IF;
     SELECT s.value,s.row_version INTO override_value,override_version FROM public.settings_scoped s
       WHERE s.key=price_key AND s.scope='BRANCH' AND s.scope_id=p_branch;
     SELECT s.value INTO effective FROM public.settings_scoped s WHERE s.key=price_key AND
       ((s.scope='BRANCH' AND s.scope_id=p_branch) OR (s.scope='CLUSTER' AND s.scope_id=coalesce(nullif(shop.group_id,''),'default'))
        OR s.scope='GLOBAL') ORDER BY CASE s.scope WHEN 'BRANCH' THEN 1 WHEN 'CLUSTER' THEN 2 ELSE 3 END LIMIT 1;
     IF local_price AND override_value IS NULL AND effective IS NOT NULL AND
        ((effective ? 'ecom_price' AND NOT vals ? 'ecom_price') OR (effective ? 'selling_price' AND NOT vals ? 'price'))
       THEN RAISE EXCEPTION '%include both prices to preserve the inherited price override.',link; END IF;
   END IF;
   FOR field,proposed IN SELECT key,value FROM jsonb_each(vals) LOOP
     IF field NOT IN ('new_name','new_barcode','new_sku','category','product_group','sub_category','brand','unit',
       'reorder_level','price','tax_rate_percent','ecom_price','ecom_visible') THEN RAISE EXCEPTION '%unsupported field.',link; END IF;
     IF (field IN ('price','ecom_price','tax_rate_percent') AND public.has_perm('can_edit_product_price') IS NOT TRUE)
       OR (field IN ('ecom_price','ecom_visible') AND public.has_perm('can_publish_product') IS NOT TRUE)
       OR (field NOT IN ('price','ecom_price','ecom_visible') AND public.has_perm('can_edit_product_details') IS NOT TRUE)
       OR (field='new_barcode' AND public.has_perm('can_link_product_barcode') IS NOT TRUE)
       THEN RAISE EXCEPTION '%field access denied.',link USING ERRCODE='42501'; END IF;
     IF field IN ('price','ecom_price','tax_rate_percent','reorder_level') THEN
       IF jsonb_typeof(proposed)<>'number' OR proposed::numeric<>round(proposed::numeric,2)
         OR proposed::numeric NOT BETWEEN 0 AND 999999999.99
         OR (field IN ('price','ecom_price') AND proposed::numeric=0)
         OR (field='tax_rate_percent' AND proposed::numeric>100)
         OR (field='reorder_level' AND proposed::numeric<>trunc(proposed::numeric))
         THEN RAISE EXCEPTION '%invalid %.',link,field; END IF;
     ELSIF field='ecom_visible' THEN
       IF jsonb_typeof(proposed)<>'boolean' THEN RAISE EXCEPTION '%invalid visibility.',link; END IF;
     ELSIF jsonb_typeof(proposed)<>'string' OR length(btrim(vals->>field)) NOT BETWEEN 1 AND 255
       OR vals->>field<>btrim(vals->>field) OR vals->>field ~ '[[:cntrl:]]'
       THEN RAISE EXCEPTION '%invalid %.',link,field;
     END IF;
     rel:=CASE field WHEN 'new_name' THEN 'name' WHEN 'new_sku' THEN 'sku' WHEN 'new_barcode' THEN 'barcode'
          WHEN 'price' THEN 'selling_price' ELSE field END;
     old:=CASE WHEN field='tax_rate_percent' THEN to_jsonb(p.tax_rate*100)
          WHEN local_price AND field IN ('price','ecom_price') THEN coalesce(effective->rel,to_jsonb(p)->rel)
          ELSE to_jsonb(p)->rel END;
     IF proposed IS NOT DISTINCT FROM old AND NOT (local_price AND field IN ('price','ecom_price')
          AND (override_value->rel) IS DISTINCT FROM proposed) THEN CONTINUE; END IF;
     IF field IN ('new_barcode','new_sku') THEN
       code:=lower(vals->>field);
       IF p_operation IS NOT NULL THEN PERFORM pg_advisory_xact_lock(hashtextextended(code,1)); END IF;
       IF (field='new_sku' AND length(code)>128) OR EXISTS(
         SELECT FROM public.products other WHERE other.id<>p.id AND (lower(btrim(other.barcode))=code
          OR lower(btrim(other.sku))=code OR EXISTS(SELECT FROM unnest(other.barcode_aliases) a WHERE lower(btrim(a))=code)
          OR EXISTS(SELECT FROM jsonb_array_elements(CASE WHEN jsonb_typeof(other.barcode_variants)='array' THEN other.barcode_variants ELSE '[]' END) v WHERE lower(btrim(v->>'code'))=code)))
          OR lower(coalesce(vals->>'new_sku',p.sku))=lower(coalesce(vals->>'new_barcode',p.barcode))
          OR (SELECT count(*) FROM jsonb_array_elements(p_request->'items') e
              WHERE code IN (lower(e->'values'->>'new_sku'),lower(e->'values'->>'new_barcode')))>1
         THEN RAISE EXCEPTION '%check conflicting product codes.',link; END IF;
     END IF;
     prior:=prior||jsonb_build_object(field,old);
     changes:=changes||jsonb_build_object(field,proposed);
   END LOOP;
   plan:=plan||jsonb_build_array(jsonb_build_object('id',p.id,'before',prior,'changes',changes,
     'branchVersion',override_version,'effectivePrice',CASE WHEN vals ? 'price' THEN
       CASE WHEN local_price THEN vals->'price' ELSE coalesce(effective->'selling_price',vals->'price') END END));
 END LOOP;
 IF p_operation IS NULL THEN RETURN jsonb_build_object('plan',plan); END IF;
 IF plan IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'Prices changed. Review the file again.'; END IF;
 PERFORM set_config('pos.updated_by',staff,true);
 INSERT INTO private.catalogue_sheet_receipts(operation_id,actor,branch,submitted,preview)
   VALUES(p_operation,actor,p_branch,p_request,plan);
 FOR item IN SELECT value FROM jsonb_array_elements(plan) LOOP
   vals:=item->'changes'; prices:='{}';
   IF local_price THEN
     IF vals ? 'price' THEN prices:=prices||jsonb_build_object('selling_price',vals->'price'); END IF;
     IF vals ? 'ecom_price' THEN prices:=prices||jsonb_build_object('ecom_price',vals->'ecom_price'); END IF;
     vals:=vals-'price'-'ecom_price';
   END IF;
   IF prices<>'{}' THEN
     price_key:='product_price:'||(item->>'id');
     IF item->>'branchVersion' IS NULL THEN
       INSERT INTO public.settings_scoped(scope,scope_id,key,value,is_overridden,updated_by,updated_at,row_version)
         VALUES('BRANCH',p_branch,price_key,prices,true,staff,now(),1);
     ELSE
       UPDATE public.settings_scoped SET value=value||prices,is_overridden=true,updated_by=staff,updated_at=now(),row_version=row_version+1
        WHERE scope='BRANCH' AND scope_id=p_branch AND key=price_key AND row_version=(item->>'branchVersion')::integer;
     END IF;
     IF NOT FOUND THEN RAISE EXCEPTION 'Branch price changed. Review again.'; END IF;
   END IF;
   IF vals<>'{}' THEN
     UPDATE public.products SET name=coalesce(vals->>'new_name',name),sku=coalesce(vals->>'new_sku',sku),
       barcode=coalesce(vals->>'new_barcode',barcode),category=coalesce(vals->>'category',category),
       product_group=coalesce(vals->>'product_group',product_group),sub_category=coalesce(vals->>'sub_category',sub_category),
       unit=coalesce(vals->>'unit',unit),brand=coalesce(vals->>'brand',brand),
       tax_rate=coalesce((vals->>'tax_rate_percent')::numeric/100,tax_rate),
       selling_price=coalesce((vals->>'price')::numeric,selling_price),
       ecom_price=coalesce((vals->>'ecom_price')::numeric,ecom_price),
       ecom_visible=coalesce((vals->>'ecom_visible')::boolean,ecom_visible),
       reorder_level=coalesce((vals->>'reorder_level')::integer,reorder_level),updated_at=clock_timestamp()
     WHERE id=(item->>'id')::uuid;
     IF NOT FOUND THEN RAISE EXCEPTION 'Product changed. Review again.'; END IF;
   END IF;
 END LOOP;
 RETURN jsonb_build_object('operation',p_operation,'plan',plan);
END $fn$;
REVOKE ALL ON FUNCTION public.review_catalogue_sheet(text,jsonb,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.review_catalogue_sheet(text,jsonb,uuid,jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';

