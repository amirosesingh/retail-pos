-- Replace only the private, authorized writer. No existing product is changed on installation.
CREATE OR REPLACE FUNCTION private.sales_report_visibility(req jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE
 actor public.app_users; choice jsonb; movement uuid; delta integer; units bigint;
 result jsonb; action text:=req->>'sizeAction'; location text; pid uuid; op uuid;
 p public.products; r private.size_counts; previous private.size_changes;
 counted bigint; stock bigint; choices jsonb:=req->'counts'; expected text[]; provided text[];
 created_here boolean:=false;
 restoring boolean:=coalesce(req->'restoreArchived'='true'::jsonb,false);
 at_time timestamptz; managing boolean:=coalesce(req->>'purpose'='manage',false);
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in again.' USING ERRCODE='42501'; END IF;
 IF req->>'scope' IS DISTINCT FROM 'read' THEN
   -- Authorize all edited branches before locking. Preserve native idempotent replay.
   PERFORM private.visibility_period_writer(jsonb_build_object('staff',req->>'staff','branches',req->'branches',
     'scope','read','version',2,'purpose','manage'));
   FOR location IN SELECT b FROM jsonb_array_elements_text(req->'branches') b ORDER BY b LOOP
     PERFORM pg_advisory_xact_lock(hashtextextended('report location:'||location,0));
     IF EXISTS(SELECT FROM private.size_counts x JOIN jsonb_array_elements(req->'items') j
       ON x.product=(j->>'id')::uuid WHERE x.branch=location AND (x.ends_at IS NULL OR
        (req->>'hidden'='true' AND coalesce((req->>'from')::timestamptz,clock_timestamp())<x.ends_at
           AND coalesce((req->>'until')::timestamptz,'infinity')>x.starts_at)))
       AND NOT EXISTS (SELECT FROM private.report_visibility_changes c WHERE c.operation=(req->>'operation')::uuid)
     THEN RAISE EXCEPTION 'Choose a whole-product period outside this product’s size tracking dates.'; END IF;
   END LOOP;
   RETURN private.visibility_period_writer(req);
 END IF;
 result:=private.visibility_period_writer(req);
 IF (action IS NOT NULL OR req ? 'receipts' OR req ? 'sizeVersion') AND
    (req->>'version' IS DISTINCT FROM '2' OR req->>'sizeVersion' IS DISTINCT FROM '1'
      OR (req ? 'receipts' AND req->>'purpose' IS DISTINCT FROM 'view')) THEN
   RAISE EXCEPTION 'Use the authorized size report.' USING ERRCODE='42501';
 END IF;
 IF action IS NOT NULL THEN
   IF NOT managing OR pg_column_size(req)>65536 OR jsonb_array_length(req->'branches')<>1 OR action NOT IN ('open','close','intake','stockOut','recount')
      OR public.has_perm('can_adjust_stock') IS NOT TRUE THEN
     RAISE EXCEPTION 'A single authorized shop and stock count permission are required.' USING ERRCODE='42501';
   END IF;
   op:=(req->>'operation')::uuid; pid:=(req->>'product')::uuid;
   location:=req->'branches'->>0;
   IF op IS NULL OR pid IS NULL THEN RAISE EXCEPTION 'Choose a product and review again.'; END IF;
   SELECT * INTO actor FROM public.app_users a WHERE a.auth_user_id=auth.uid()
     AND a.user_id=req->>'staff' AND a.is_active AND (nullif(a.store_id,'') IS NULL OR a.store_id=location)
     FOR SHARE;
   IF NOT FOUND OR actor.permissions->'page:stock'='false'::jsonb
     OR actor.permissions->'page:inventory'='false'::jsonb OR public.store_visible(location) IS NOT TRUE
     OR (req ? 'price' AND (action<>'intake' OR public.has_perm('can_add_new_product') IS NOT TRUE
         OR public.has_perm('can_edit_product_price') IS NOT TRUE)) THEN
     RAISE EXCEPTION 'Check stock, branch and product permissions.' USING ERRCODE='42501';
   END IF;
   IF req ? 'restoreArchived' AND (NOT restoring OR action<>'intake' OR req ? 'price'
        OR public.has_perm('can_restore_product') IS NOT TRUE) THEN
     RAISE EXCEPTION 'Restore and stock permissions are required.' USING ERRCODE='42501';
   END IF;
   IF action='recount' AND coalesce(actor.role::text='admin' OR actor.role_slug='admin',false) IS NOT TRUE THEN
     RAISE EXCEPTION 'An administrator must confirm the count.' USING ERRCODE='42501';
   END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended('size operation:'||op::text,0));
   SELECT * INTO previous FROM private.size_changes WHERE operation=op;
   IF FOUND THEN
     IF previous.actor<>auth.uid() OR previous.request<>req THEN RAISE EXCEPTION 'Different stock review.'; END IF;
     RETURN jsonb_build_object('operation',op);
   END IF;
   -- Preserve exact replays from older tills, but don't create a new
   -- rule that automatically separates future deliveries.
   IF action='open' THEN
     RAISE EXCEPTION 'Update the POS to record a separate intake.';
   END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended('report location:'||location,0));
   IF req ? 'price' THEN
     PERFORM private.create_intake_product(req,pid,location);
     created_here:=true;
   END IF;
   SELECT * INTO p FROM public.products WHERE id=pid AND deleted_at IS NULL FOR UPDATE;
   IF NOT FOUND OR (public.product_available_in_catalogue(pid,location) IS NOT TRUE AND
      NOT EXISTS(SELECT FROM private.clearance_received_product_ids(ARRAY[location]) i WHERE i=pid))
   THEN RAISE EXCEPTION 'Product unavailable for this shop.' USING ERRCODE='42501'; END IF;
   SELECT * INTO r FROM private.size_counts WHERE product=pid AND branch=location AND ends_at IS NULL FOR UPDATE;
   at_time:=date_trunc('milliseconds',clock_timestamp());
   IF action='close' THEN
     IF r.operation IS NULL OR r.operation IS DISTINCT FROM (req->>'run')::uuid THEN
       RAISE EXCEPTION 'Size count changed. Refresh and review again.'; END IF;
     IF EXISTS(SELECT FROM private.size_balances b WHERE b.run=r.operation AND b.fixed_quantity IS NOT NULL)
       THEN RAISE EXCEPTION 'Review stock-out and enter a reason for this intake.'; END IF;
     UPDATE private.size_counts SET ends_at=at_time WHERE operation=r.operation;
   ELSE
     IF r.operation IS DISTINCT FROM (req->>'run')::uuid OR (coalesce(r.review,false) AND action<>'recount')
        OR p.barcode IS DISTINCT FROM req->>'barcode' OR p.name IS DISTINCT FROM req->>'name'
        OR (p.is_archived IS NOT FALSE AND NOT created_here AND NOT restoring AND action<>'recount')
        OR jsonb_typeof(p.stock_by_store) IS DISTINCT FROM 'object'
        OR EXISTS(SELECT FROM private.size_balances b WHERE b.run=r.operation AND b.fixed_quantity IS NULL)
        OR EXISTS (SELECT FROM private.report_hidden_products WHERE product=pid AND branch=location)
        OR EXISTS (SELECT FROM private.report_visibility_periods WHERE product=pid AND branch=location
           AND superseded_by IS NULL AND (ends_at IS NULL OR ends_at>at_time)) THEN
       RAISE EXCEPTION 'Refresh Inventory and check the selected product and its existing rules.';
     END IF;
     -- The archive flag belongs to the shared product. Never reactivate
     -- stock held elsewhere or accept a stale preview of a now-active item.
     IF restoring AND (p.is_archived IS NOT TRUE OR p.stock_quantity IS DISTINCT FROM 0
          OR EXISTS (SELECT FROM jsonb_each_text(p.stock_by_store) b WHERE b.value IS DISTINCT FROM '0')
          OR EXISTS (SELECT FROM private.size_balances b WHERE b.run=r.operation
                     AND (b.on_hand<>0 OR b.fixed_left<>0))) THEN
       RAISE EXCEPTION 'Only an archived product with zero stock can be restored here. Refresh Inventory.';
     END IF;
     IF action IN ('stockOut','recount') AND (r.operation IS NULL OR jsonb_typeof(req->'reason') IS DISTINCT FROM 'string'
        OR length(btrim(req->>'reason')) NOT BETWEEN 1 AND 250 OR req->>'reason' ~ '[[:cntrl:]]') THEN
       RAISE EXCEPTION 'Select an active intake and give a reason for this change.';
     END IF;
     IF jsonb_typeof(choices) IS DISTINCT FROM 'array' OR jsonb_array_length(choices) NOT BETWEEN 1 AND 201
        OR EXISTS(SELECT FROM jsonb_array_elements(choices) j WHERE
          jsonb_typeof(j->'code') IS DISTINCT FROM 'string'
          OR jsonb_typeof(j->'qty') IS DISTINCT FROM 'number' OR j->>'qty' !~ '^(0|-?[1-9][0-9]{0,8})$'
          OR jsonb_typeof(j->'units') IS DISTINCT FROM 'number' OR j->>'units' !~ '^(0|[1-9][0-9]{0,8})$')
     THEN RAISE EXCEPTION 'Enter whole stock counts and quantities for every barcode.'; END IF;
     SELECT array_agg(v ORDER BY v) INTO expected FROM
       (SELECT ''::text v UNION ALL SELECT j->>'code' FROM jsonb_array_elements(coalesce(p.barcode_variants,'[]')) j) codes;
     SELECT array_agg(j->>'code' ORDER BY j->>'code'),sum((j->>'qty')::int),sum((j->>'units')::int)
        INTO provided,counted,units FROM jsonb_array_elements(choices) j;
     stock:=coalesce((p.stock_by_store->>location)::int,0);
     IF provided IS DISTINCT FROM expected OR cardinality(expected)<>(SELECT count(DISTINCT lower(k)) FROM unnest(expected) k)
        OR stock<>counted OR nullif(btrim(p.barcode),'') IS NULL
        OR lower(p.barcode)=ANY(SELECT lower(k) FROM unnest(expected) k)
        OR EXISTS(SELECT FROM jsonb_object_keys(p.stock_by_store) k WHERE lower(k)=lower(location) AND k<>location)
        OR (action='intake' AND (units<1 OR units>1000000))
        OR (cardinality(expected)>1 AND EXISTS(SELECT FROM jsonb_array_elements(choices) j WHERE (j->>'qty')::int<0)) THEN
       RAISE EXCEPTION 'Check current stock, quantity and all size barcodes for this shop.';
     END IF;
     IF action='recount' THEN
       -- Reconcile only an uncertain breakdown. Stock is already recorded by
       -- the branch workflow. Bind each previous value and the product version
       -- to the operator's review, including replays after an uncertain reply.
       IF r.operation IS NULL OR p.row_version IS NULL OR req->>'stockVersion' IS DISTINCT FROM p.row_version::text
          OR (NOT r.review AND (SELECT sum(on_hand) FROM private.size_balances WHERE run=r.operation)=stock)
          OR (SELECT count(*) FROM private.size_balances WHERE run=r.operation)<>cardinality(expected)
          OR EXISTS(SELECT FROM jsonb_array_elements(choices) j
            LEFT JOIN private.size_balances b ON b.run=r.operation AND b.code=j->>'code'
            WHERE b.fixed_left IS NULL OR j->'beforeQty' IS DISTINCT FROM to_jsonb(b.on_hand)
              OR j->'beforeUnits' IS DISTINCT FROM to_jsonb(b.fixed_left)
              OR (j->>'units')::int>(j->>'qty')::int
              OR (j->>'units')::int>b.fixed_left-b.count_adjustment) THEN
         RAISE EXCEPTION 'Check the count against current stock and the original unsold intake. Reopen History.';
       END IF;
       INSERT INTO private.size_changes(operation,actor,request) VALUES(op,auth.uid(),req);
       UPDATE private.size_balances b SET on_hand=(j->>'qty')::int,
         remaining=(j->>'qty')::int-(j->>'units')::int,
         count_adjustment=b.count_adjustment+((j->>'units')::int-b.fixed_left),
         fixed_left=(j->>'units')::int
         FROM jsonb_array_elements(choices) j WHERE b.run=r.operation AND b.code=j->>'code';
       UPDATE private.size_counts SET review=false,recounted_at=at_time WHERE operation=r.operation;
       RETURN jsonb_build_object('operation',op);
     END IF;
     IF r.operation IS NULL THEN
       INSERT INTO private.size_counts(operation,branch,product,starts_at)
         VALUES(op,location,pid,at_time) RETURNING * INTO r;
       INSERT INTO private.size_balances(run,code,opening,on_hand,remaining,separate,fixed_quantity,fixed_left)
         SELECT op,j->>'code',greatest(0,(j->>'qty')::int),(j->>'qty')::int,greatest(0,(j->>'qty')::int),false,0,0
         FROM jsonb_array_elements(choices) j;
     ELSIF (SELECT count(*) FROM private.size_balances b WHERE b.run=r.operation)<>cardinality(expected)
         OR EXISTS (SELECT FROM jsonb_array_elements(choices) j
           LEFT JOIN private.size_balances b ON b.run=r.operation AND b.code=j->>'code'
           WHERE b.on_hand IS DISTINCT FROM (j->>'qty')::int
           OR (action='stockOut' AND b.fixed_left<>(j->>'units')::int)) THEN
       RAISE EXCEPTION 'The remaining quantity changed. Reopen History and review again.';
     END IF;
     INSERT INTO private.size_changes(operation,actor,request) VALUES(op,auth.uid(),req);
     FOR choice IN SELECT j FROM jsonb_array_elements(choices) j WHERE (j->>'units')::int>0 ORDER BY j->>'code' LOOP
       delta:=(choice->>'units')::int * CASE WHEN action='stockOut' THEN -1 ELSE 1 END;
       movement:=gen_random_uuid();
       IF public.stock_apply_delta(movement,pid,location,delta) IS DISTINCT FROM stock+delta THEN
         RAISE EXCEPTION 'Stock could not be verified. Refresh Inventory.';
       END IF;
       INSERT INTO public.stock_adjustments(id,product_id,product_name,sku,barcode,store_id,reason,note,
         previous_stock,updated_stock,delta,cost_impact,staff_id,staff_name,role,created_at)
       VALUES(movement,pid,p.name,p.sku,coalesce(nullif(choice->>'code',''),p.barcode),location,
         CASE WHEN delta>0 THEN 'received_off_po' ELSE 'correction' END,
         CASE WHEN delta>0 THEN 'Separate intake' ELSE 'Stock-out · '||btrim(req->>'reason') END,
         stock,stock+delta,delta,round(p.cost_price*delta,2),actor.user_id,actor.full_name,actor.role::text,at_time);
       INSERT INTO private.report_stock_entries(movement,operation,run,code,units,recorded_at)
         VALUES(movement,op,r.operation,choice->>'code',delta,at_time);
       IF delta>0 THEN
         UPDATE private.size_balances SET on_hand=on_hand+delta,fixed_quantity=fixed_quantity+delta,fixed_left=fixed_left+delta,separate=true
           WHERE run=r.operation AND code=choice->>'code';
       END IF;
       stock:=stock+delta;
     END LOOP;
     IF restoring THEN
       -- Automatic mode restores on the stock delta. Manual mode needs
       -- the separately authorized restore, in this same transaction.
       UPDATE public.products SET is_archived=false, archived_at=NULL
        WHERE id=pid AND deleted_at IS NULL AND is_archived IS TRUE;
       IF NOT EXISTS (SELECT FROM public.products WHERE id=pid AND deleted_at IS NULL
          AND is_archived IS FALSE AND (stock_by_store->>location)::integer=stock
          AND stock>0 AND stock_quantity=stock) THEN
         RAISE EXCEPTION 'Could not restore the product. No stock was added.';
       END IF;
     END IF;
     IF created_here AND NOT EXISTS (SELECT FROM public.products WHERE id=pid
        AND owner_store_id=location AND deleted_at IS NULL AND is_archived IS FALSE
        AND (stock_by_store->>location)::integer=stock AND stock>0) THEN
       RAISE EXCEPTION 'The new product did not become active. No stock was added.';
     END IF;
     IF action='stockOut' THEN
       -- Freeze the last verified breakdown as historical evidence. No active
       -- selection remains. The stock-out above is the only inventory effect.
       UPDATE private.size_counts SET ends_at=at_time WHERE operation=r.operation;
     END IF;
     RETURN jsonb_build_object('operation',op);
   END IF;
   INSERT INTO private.size_changes(operation,actor,request) VALUES(op,auth.uid(),req);
   RETURN jsonb_build_object('operation',op);
 END IF;
 IF req->>'sizeVersion' IS DISTINCT FROM '1' THEN
   IF EXISTS(SELECT FROM private.size_counts x WHERE (req->'branches') ? x.branch) THEN
     RAISE EXCEPTION 'Update the POS before using size-based reporting.'; END IF;
   RETURN result;
 END IF;
 IF req ? 'receipts' AND (jsonb_typeof(req->'receipts') IS DISTINCT FROM 'array'
    OR jsonb_array_length(req->'receipts')>250) THEN RAISE EXCEPTION 'Choose up to 250 receipts.'; END IF;
 IF req ? 'receipts' THEN
   RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('branch', x.branch,'product',x.product,'run',x.operation,
        'sale',l.sale,'item',l.item,'code',l.code,'qty',l.quantity,'prior',l.prior,'separate',b.separate)),'[]')
     FROM jsonb_array_elements_text(req->'receipts') i
     JOIN private.size_issues l ON l.sale=i::uuid JOIN private.size_counts x ON l.run=x.operation
     JOIN private.size_balances b ON b.run=l.run AND b.code=l.code
     JOIN public.sales s ON s.id=l.sale AND s.store_id=x.branch
     JOIN public.sale_items a ON a.id=l.item AND a.sale_id=l.sale AND a.product_id=x.product
       AND a.quantity=l.quantity AND coalesce(a.variant_code,'')=l.code
     WHERE (req->'branches') ? x.branch);
 END IF;
 RETURN (SELECT jsonb_agg(t || jsonb_build_object('stockIntake',
    managing AND public.has_perm('can_adjust_stock') IS TRUE,
    'restoreIntake',managing AND public.has_perm('can_adjust_stock') IS TRUE
        AND public.has_perm('can_restore_product') IS TRUE,'sizePeriods',coalesce((
    SELECT jsonb_agg(jsonb_build_object('product',x.product,'run',x.operation,'from',x.starts_at,
      'until',x.ends_at,'review',x.review) || CASE WHEN managing AND (x.ends_at IS NULL OR EXISTS (SELECT FROM private.report_stock_entries e WHERE e.run=x.operation))
        AND public.has_perm('can_adjust_stock') IS TRUE THEN jsonb_build_object(
          'stockVersion',(SELECT prod.row_version::text FROM public.products prod WHERE prod.id=x.product),
          'recountedAt',x.recounted_at,'balances',(
         SELECT jsonb_agg(jsonb_build_object('code',code,'opening',opening,'onHand',on_hand,
          'remaining',remaining,'separate',separate) ||
          CASE WHEN b.fixed_quantity IS NULL THEN '{}'::jsonb ELSE
            jsonb_build_object('fixed',b.fixed_quantity,'left',b.fixed_left,'adjustment',b.count_adjustment,'entries',coalesce((
              SELECT jsonb_agg(jsonb_build_object('at',e.recorded_at,'units',e.units) ORDER BY e.recorded_at,e.operation)
              FROM private.report_stock_entries e WHERE e.run=b.run AND e.code=b.code),'[]'::jsonb),'sold',(
              SELECT coalesce(sum(l.quantity-l.prior),0) FROM private.size_issues l
                WHERE l.run=b.run AND l.code=b.code AND l.quantity>0))
          END ORDER BY b.code) FROM private.size_balances b WHERE b.run=x.operation))
        ELSE '{}'::jsonb END ORDER BY x.starts_at)
      FROM private.size_counts x WHERE x.branch=t->>'branch'
    ),'[]'::jsonb))) FROM jsonb_array_elements(result) t);
END $fn$;

REVOKE ALL ON FUNCTION private.sales_report_visibility(jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION private.sales_report_visibility(jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
