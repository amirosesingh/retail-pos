-- No row changes on installation. The migration runner owns the transaction.
-- NULL preserves previously enrolled delivery rules. For an intake, remaining
-- counts regular units and on_hand includes all units of that barcode.
ALTER TABLE private.size_counts ADD COLUMN recounted_at timestamptz;
ALTER TABLE private.size_balances
  ADD COLUMN fixed_quantity integer CHECK (fixed_quantity >= 0),
  ADD COLUMN fixed_left integer CHECK (fixed_left BETWEEN 0 AND fixed_quantity),
  ADD COLUMN count_adjustment integer NOT NULL DEFAULT 0 CHECK (count_adjustment<=0),
  ADD CONSTRAINT size_fixed_consistent CHECK ((fixed_quantity IS NULL)=(fixed_left IS NULL)
    AND (fixed_left IS NULL OR (remaining=greatest(0,on_hand-fixed_left)
      AND fixed_left-count_adjustment<=fixed_quantity)));

CREATE TABLE private.report_stock_entries (
  movement uuid PRIMARY KEY,
  operation uuid NOT NULL REFERENCES private.size_changes(operation),
  run uuid NOT NULL, code text NOT NULL,
  units integer NOT NULL CHECK (units<>0), recorded_at timestamptz NOT NULL,
  UNIQUE(operation,code),
  FOREIGN KEY (run,code) REFERENCES private.size_balances(run,code)
);
CREATE INDEX report_stock_entry_history ON private.report_stock_entries(run,code,recorded_at);
ALTER TABLE private.report_stock_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.report_stock_entries FROM PUBLIC,anon,authenticated,service_role;

-- Only the authorized writer below may create a previously unseen barcode.
CREATE FUNCTION private.create_intake_product(entry jsonb,pid uuid,location text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE code text:=entry->>'barcode'; amount text:=entry->>'price';
BEGIN
  IF coalesce(code,'') !~ '^[A-Za-z0-9._/-]{1,80}$' OR length(btrim(coalesce(entry->>'name',''))) NOT BETWEEN 1 AND 120
    OR jsonb_typeof(entry->'name') IS DISTINCT FROM 'string' OR entry->>'name' ~ '[[:cntrl:]]'
    OR coalesce(amount,'') !~ '^[0-9]{1,8}([.][0-9]{1,2})?$' OR amount::numeric<=0
  THEN RAISE EXCEPTION '%check the barcode, product name and selling price.','New product · '; END IF;
  IF EXISTS (SELECT FROM public.products existing WHERE
    lower(btrim(existing.barcode))=lower(code) OR lower(btrim(existing.sku))=lower(code)
    OR (code ~ '^[0-9]+$' AND existing.barcode ~ '^[0-9]+$' AND ltrim(existing.barcode,'0')=ltrim(code,'0'))
    OR EXISTS (SELECT FROM unnest(existing.barcode_aliases) a WHERE lower(btrim(a))=lower(code))
    OR EXISTS (SELECT FROM jsonb_array_elements(existing.barcode_variants) v WHERE lower(btrim(v->>'code'))=lower(code)))
    OR EXISTS (SELECT FROM public.product_barcodes pb WHERE lower(btrim(pb.barcode))=lower(code))
  THEN RAISE EXCEPTION '%code unavailable. Check the barcode and leading zeros.','New product · '; END IF;
  -- Normal product triggers allocate the global SKU and apply the zero-stock policy.
  INSERT INTO public.products(id,barcode,name,selling_price,stock_quantity,stock_by_store,owner_store_id)
    VALUES(pid,code,btrim(entry->>'name'),amount::numeric,0,'{}',location);
END $fn$;
REVOKE ALL ON FUNCTION private.create_intake_product(jsonb,uuid,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION private.size_apply_line(i public.sale_items, before_return bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE
 s public.sales; r private.size_counts; b private.size_balances; line private.size_issues;
 code_key text := coalesce(i.variant_code,''); q bigint:=i.quantity;
 available bigint; n bigint; old_units bigint:=0; returned_now bigint; newer bigint;
 baseline bigint; original uuid; original_at timestamptz; remaining_return bigint;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM private.size_counts WHERE product=i.product_id AND ends_at IS NULL) THEN RETURN; END IF;
 SELECT * INTO s FROM public.sales WHERE id=i.sale_id;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT * INTO r FROM private.size_counts WHERE product=i.product_id AND branch=s.store_id
   AND ends_at IS NULL FOR UPDATE;
 IF NOT FOUND OR r.review THEN RETURN; END IF;
 SELECT * INTO b FROM private.size_balances WHERE run=r.operation AND code=code_key;
 IF NOT FOUND OR q IS NULL OR q=0 OR NOT isfinite(s.created_at) OR s.created_at IS NULL THEN
   UPDATE private.size_counts SET review=true WHERE operation=r.operation;
   RETURN;
 END IF;
 IF s.created_at<r.starts_at THEN
   -- Only an update to an existing receipt can prove a pre-count return.
   -- An old sale first uploaded after enrollment needs a count check.
   returned_now:=CASE WHEN s.is_refunded THEN q ELSE coalesce(i.refunded_qty,0) END;
   SELECT returned INTO baseline FROM private.size_prior_returns WHERE run=r.operation AND item=i.id AND code=code_key;
   baseline:=coalesce(baseline,before_return);
   IF before_return IS NULL OR q<=0 OR returned_now<baseline OR returned_now>q OR baseline<0 THEN
     UPDATE private.size_counts SET review=true WHERE operation=r.operation;
   ELSIF returned_now>baseline THEN
     INSERT INTO private.size_prior_returns(run,code,item,returned) VALUES(r.operation,code_key,i.id,returned_now)
       ON CONFLICT(run,item) DO UPDATE SET returned=excluded.returned;
     UPDATE private.size_balances SET on_hand=on_hand+returned_now-baseline,
       remaining=CASE WHEN fixed_left IS NULL THEN remaining+returned_now-baseline
         ELSE greatest(0,on_hand+returned_now-baseline-fixed_left) END
       WHERE run=r.operation AND code=code_key;
   END IF;
   RETURN;
 END IF;
 SELECT * INTO line FROM private.size_issues WHERE item=i.id;
 IF NOT FOUND THEN
   IF q>0 THEN
     -- Extra sales past zero stay in the regular balance. The separate
     -- allocation can never exceed the recorded, unsold intake.
     old_units:=CASE WHEN b.fixed_left IS NULL THEN least(b.remaining,q)
       ELSE q-least(b.fixed_left,greatest(0,q-b.remaining)) END;
   ELSE
     -- The linked original must be unique in this branch. An exchange must
     -- never consume a different size or use a bill number from another shop.
     SELECT (array_agg(a.id))[1],min(a.created_at) INTO original,original_at FROM public.sales a
       WHERE a.store_id=s.store_id AND a.bill_number=s.original_bill_number
         AND a.exchanged_to_bill_number=s.bill_number AND a.id<>s.id AND NOT coalesce(a.is_refunded,false)
       HAVING count(*)=1;
     remaining_return:=-q;
     IF original IS NOT NULL AND original_at>=r.starts_at THEN
       IF (SELECT coalesce(sum(x.quantity-x.returned-x.exchanged),0) FROM private.size_issues x
           WHERE x.run=r.operation AND x.sale=original AND x.code=code_key AND x.quantity>0)<remaining_return THEN
         UPDATE private.size_counts SET review=true WHERE operation=r.operation;
         RETURN;
       END IF;
       FOR line IN SELECT * FROM private.size_issues x WHERE x.run=r.operation
          AND x.sale=original AND x.code=code_key AND x.quantity>0 ORDER BY
          greatest(0,x.quantity-x.returned-x.exchanged-x.prior) DESC,x.item DESC FOR UPDATE LOOP
         available:=line.quantity-line.returned-line.exchanged;
         n:=least(available,remaining_return);
         newer:=greatest(0,available-line.prior);
         old_units:=old_units-greatest(0,n-newer);
         UPDATE private.size_issues SET exchanged=exchanged+n WHERE item=line.item;
         remaining_return:=remaining_return-n;
         EXIT WHEN remaining_return=0;
       END LOOP;
     ELSIF original IS NOT NULL AND original_at<r.starts_at AND EXISTS(
       SELECT FROM public.sale_items a WHERE a.sale_id=original AND a.product_id=i.product_id
          AND coalesce(a.variant_code,'')=code_key AND a.quantity>=-q
     ) THEN
       old_units:=q;
       remaining_return:=0;
     END IF;
     IF remaining_return<>0 THEN
       UPDATE private.size_counts SET review=true WHERE operation=r.operation;
       RETURN;
     END IF;
   END IF;
   INSERT INTO private.size_issues(item,run,code,sale,quantity,prior)
     VALUES(i.id,r.operation,code_key,i.sale_id,q,old_units) RETURNING * INTO line;
   UPDATE private.size_balances SET on_hand=on_hand-q,
     fixed_left=fixed_left-q+old_units,
     remaining=CASE WHEN fixed_left IS NULL THEN remaining-old_units
       ELSE greatest(0,on_hand-fixed_left-old_units) END
     WHERE run=r.operation AND code=code_key;
 ELSIF line.run<>r.operation OR line.code<>code_key OR line.quantity<>q OR line.sale<>i.sale_id THEN
   UPDATE private.size_counts SET review=true WHERE operation=r.operation;
   RETURN;
 END IF;
 -- An item-level refund followed by its bill flag must only replenish once.
 IF q>0 THEN
   returned_now:=CASE WHEN s.is_refunded THEN q ELSE coalesce(i.refunded_qty,0) END;
   IF returned_now<line.returned OR returned_now+line.exchanged>q THEN
     UPDATE private.size_counts SET review=true WHERE operation=r.operation;
   ELSIF returned_now>line.returned THEN
     n:=returned_now-line.returned;
     newer:=greatest(0,q-line.prior-line.returned-line.exchanged);
     UPDATE private.size_balances SET on_hand=on_hand+n,
       fixed_left=fixed_left+least(n,newer),
       remaining=CASE WHEN fixed_left IS NULL THEN remaining+greatest(0,n-newer)
         ELSE greatest(0,on_hand-fixed_left+greatest(0,n-newer)) END
       WHERE run=r.operation AND code=code_key;
     UPDATE private.size_issues SET returned=returned_now WHERE item=i.id;
   END IF;
 END IF;
END $fn$;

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
   AND NEW.quantity_delta<>0 THEN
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

CREATE OR REPLACE FUNCTION private.sales_report_visibility(req jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE
 actor public.app_users; choice jsonb; movement uuid; delta integer; units bigint;
 result jsonb; action text:=req->>'sizeAction'; location text; pid uuid; op uuid;
 p public.products; r private.size_counts; previous private.size_changes;
 counted bigint; stock bigint; choices jsonb:=req->'counts'; expected text[]; provided text[];
 created_here boolean:=false;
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
        -- Only our own new row can be temporarily archived at its zero opening.
        OR (p.is_archived IS NOT FALSE AND NOT created_here AND action<>'recount')
        OR jsonb_typeof(p.stock_by_store) IS DISTINCT FROM 'object'
        OR EXISTS(SELECT FROM private.size_balances b WHERE b.run=r.operation AND b.fixed_quantity IS NULL)
        OR EXISTS (SELECT FROM private.report_hidden_products WHERE product=pid AND branch=location)
        OR EXISTS (SELECT FROM private.report_visibility_periods WHERE product=pid AND branch=location
           AND superseded_by IS NULL AND (ends_at IS NULL OR ends_at>at_time)) THEN
       RAISE EXCEPTION 'Refresh Inventory and check the selected product and its existing rules.';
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
    managing AND public.has_perm('can_adjust_stock') IS TRUE,'sizePeriods',coalesce((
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

NOTIFY pgrst,'reload schema';
