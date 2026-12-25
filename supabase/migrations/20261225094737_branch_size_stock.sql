-- Side ledger for counted sizes. The existing stock writers, payments and customer
-- receipts remain authoritative. The runner owns the transaction. No backfill.
CREATE TABLE private.size_counts (
  operation uuid PRIMARY KEY,
  branch text NOT NULL, product uuid NOT NULL,
  starts_at timestamptz NOT NULL, ends_at timestamptz,
  review boolean NOT NULL DEFAULT false,
  CHECK (ends_at IS NULL OR ends_at >= starts_at)
);
CREATE UNIQUE INDEX size_active_product ON private.size_counts(product,branch) WHERE ends_at IS NULL;
CREATE INDEX size_period_branch ON private.size_counts(branch,product,starts_at);
CREATE TABLE private.size_changes (
  operation uuid PRIMARY KEY, actor uuid NOT NULL, request jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE private.size_balances (
  run uuid NOT NULL REFERENCES private.size_counts(operation), code text NOT NULL,
  opening integer NOT NULL CHECK(opening >= 0), on_hand bigint NOT NULL,
  remaining bigint NOT NULL CHECK(remaining >= 0), separate boolean NOT NULL,
  PRIMARY KEY(run,code)
);
CREATE TABLE private.size_issues (
  item uuid PRIMARY KEY, run uuid NOT NULL, code text NOT NULL,
  sale uuid NOT NULL, quantity integer NOT NULL, prior bigint NOT NULL,
  returned bigint NOT NULL DEFAULT 0, exchanged bigint NOT NULL DEFAULT 0,
  FOREIGN KEY (run,code) REFERENCES private.size_balances(run,code),
  CHECK(abs(prior)<=abs(quantity::bigint))
);
-- A return against an older receipt replenishes existing units without changing
-- the receipt's earlier report classification. Keep this evidence per count.
CREATE TABLE private.size_prior_returns (
  run uuid NOT NULL, code text NOT NULL, item uuid NOT NULL,
  returned bigint NOT NULL CHECK(returned>=0),
  PRIMARY KEY(run,item),
  FOREIGN KEY (run,code) REFERENCES private.size_balances(run,code)
);
ALTER TABLE private.size_prior_returns ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.size_prior_returns FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX size_issues_source ON private.size_issues(run,code,sale);
CREATE INDEX size_issues_report ON private.size_issues(sale);
ALTER TABLE private.size_counts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.size_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.size_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.size_issues ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.size_counts,private.size_changes,private.size_balances,private.size_issues
 FROM PUBLIC,anon,authenticated,service_role;

-- A sold line gets one allocation at central acceptance, irrespective of report
-- dates or client order. A retry of an identical row has no further effect.
CREATE FUNCTION private.size_apply_line(i public.sale_items, before_return bigint) RETURNS void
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
     UPDATE private.size_balances SET on_hand=on_hand+returned_now-baseline,remaining=remaining+returned_now-baseline
       WHERE run=r.operation AND code=code_key;
   END IF;
   RETURN;
 END IF;
 SELECT * INTO line FROM private.size_issues WHERE item=i.id;
 IF NOT FOUND THEN
   IF q>0 THEN
     old_units:=least(b.remaining,q);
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
   UPDATE private.size_balances SET on_hand=on_hand-q,remaining=remaining-old_units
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
     UPDATE private.size_balances SET on_hand=on_hand+n,remaining=remaining+greatest(0,n-newer)
       WHERE run=r.operation AND code=code_key;
     UPDATE private.size_issues SET returned=returned_now WHERE item=i.id;
   END IF;
 END IF;
END $fn$;
REVOKE ALL ON FUNCTION private.size_apply_line(public.sale_items,bigint) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.size_sale_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE i public.sale_items;
BEGIN
 IF TG_TABLE_NAME='sales' THEN
   IF NEW.is_refunded IS DISTINCT FROM OLD.is_refunded AND
      EXISTS(SELECT FROM private.size_counts WHERE branch=NEW.store_id AND ends_at IS NULL) THEN
     FOR i IN SELECT * FROM public.sale_items WHERE sale_id=NEW.id AND quantity>0 ORDER BY product_id,id
     LOOP PERFORM private.size_apply_line(i,coalesce(i.refunded_qty,0)); END LOOP;
   END IF;
 ELSE
   IF TG_OP='UPDATE' AND (NEW.sale_id,NEW.product_id,NEW.variant_code,NEW.quantity,NEW.refunded_qty)
       IS NOT DISTINCT FROM (OLD.sale_id,OLD.product_id,OLD.variant_code,OLD.quantity,OLD.refunded_qty) THEN RETURN NULL; END IF;
   IF TG_OP='DELETE' OR (TG_OP='UPDATE' AND (NEW.sale_id,NEW.product_id,NEW.variant_code,NEW.quantity)
       IS DISTINCT FROM (OLD.sale_id,OLD.product_id,OLD.variant_code,OLD.quantity)) THEN
     UPDATE private.size_counts SET review=true WHERE ends_at IS NULL
       AND operation=(SELECT run FROM private.size_issues WHERE item=OLD.id);
   END IF;
   IF TG_OP<>'DELETE' AND EXISTS(SELECT FROM private.size_counts WHERE product=NEW.product_id AND ends_at IS NULL) THEN
     SELECT * INTO i FROM public.sale_items WHERE id=NEW.id;
     IF FOUND THEN
       PERFORM private.size_apply_line(i,CASE WHEN TG_OP='UPDATE' THEN coalesce(OLD.refunded_qty,0) END);
     END IF;
   END IF;
 END IF;
 RETURN NULL;
END $fn$;
REVOKE ALL ON FUNCTION private.size_sale_event() FROM PUBLIC,anon,authenticated,service_role;
CREATE CONSTRAINT TRIGGER size_sale_line AFTER INSERT OR UPDATE OR DELETE ON public.sale_items
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.size_sale_event();
CREATE CONSTRAINT TRIGGER size_sale_refund AFTER UPDATE OF is_refunded ON public.sales
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.size_sale_event();

CREATE FUNCTION private.size_delivery() RETURNS trigger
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
   UPDATE private.size_balances SET on_hand=on_hand+NEW.quantity_delta
     WHERE run=r AND code=k AND NEW.quantity_delta>0;
   IF NOT FOUND THEN UPDATE private.size_counts SET review=true WHERE operation=r; END IF;
 END IF;
 RETURN NULL;
END $fn$;
REVOKE ALL ON FUNCTION private.size_delivery() FROM PUBLIC,anon,authenticated,service_role;
CREATE CONSTRAINT TRIGGER size_receive_line AFTER INSERT OR UPDATE OR DELETE ON public.item_activity_logs
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.size_delivery();

-- A posted correction can change two sizes without changing the product
-- total. In that case there is no net stock movement. Compare the finished
-- invoice with receiving evidence at commit, including draft finalization.
-- Never silently move existing units between barcodes after a correction.
CREATE FUNCTION private.size_check_receiving_edit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE r uuid; shop text; ref text;
BEGIN
 IF TG_OP='UPDATE' AND (NEW.po_id,NEW.product_id,NEW.barcode,NEW.quantity_received)
     IS NOT DISTINCT FROM (OLD.po_id,OLD.product_id,OLD.barcode,OLD.quantity_received)
   THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT FROM private.size_counts WHERE product=OLD.product_id AND ends_at IS NULL)
   THEN RETURN NULL; END IF;
 SELECT po.store_id,coalesce(nullif(po.reference,''),po.po_number) INTO shop,ref
   FROM public.purchase_orders po WHERE po.id=OLD.po_id AND po.status='posted';
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT operation INTO r FROM private.size_counts WHERE branch=shop AND product=OLD.product_id
   AND ends_at IS NULL AND NOT review FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF ref IS NULL OR EXISTS(
   SELECT FROM (
     SELECT l.barcode,l.quantity_received::bigint AS units FROM public.purchase_order_items l
       WHERE l.po_id=OLD.po_id AND l.product_id=OLD.product_id
     UNION ALL
     SELECT m.barcode,-m.quantity_delta::bigint FROM public.item_activity_logs m
       WHERE m.store_id=shop AND m.reference=ref AND m.product_id=OLD.product_id AND m.activity_type='receive'
   ) changes GROUP BY barcode
     HAVING barcode IS NULL OR count(units)<>count(*) OR sum(units)<>0
 ) THEN UPDATE private.size_counts SET review=true WHERE operation=r; END IF;
 RETURN NULL;
END $fn$;
REVOKE ALL ON FUNCTION private.size_check_receiving_edit() FROM PUBLIC,anon,authenticated,service_role;
CREATE CONSTRAINT TRIGGER size_receiving_edit AFTER UPDATE OR DELETE ON public.purchase_order_items
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.size_check_receiving_edit();

-- Keep the previous checks and writer private. The invoker entry is rebound
-- below because SQL-standard RETURN retains a dependency on the old function.
ALTER FUNCTION private.sales_report_visibility(jsonb) RENAME TO visibility_period_writer;
REVOKE ALL ON FUNCTION private.visibility_period_writer(jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION private.sales_report_visibility(req jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE
 result jsonb; action text:=req->>'sizeAction'; location text; pid uuid; op uuid;
 p public.products; r private.size_counts; previous private.size_changes;
 counted bigint; stock bigint; choices jsonb:=req->'counts'; expected text[]; provided text[];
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
   IF NOT managing OR pg_column_size(req)>65536 OR jsonb_array_length(req->'branches')<>1 OR action NOT IN ('open','close')
      OR public.has_perm('can_adjust_stock') IS NOT TRUE THEN
     RAISE EXCEPTION 'A single authorized shop and stock count permission are required.' USING ERRCODE='42501';
   END IF;
   op:=(req->>'operation')::uuid; pid:=(req->>'product')::uuid;
   location:=req->'branches'->>0;
   IF op IS NULL OR pid IS NULL THEN RAISE EXCEPTION 'Choose a product and review again.'; END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended('size operation:'||op::text,0));
   SELECT * INTO previous FROM private.size_changes WHERE operation=op;
   IF FOUND THEN
     IF previous.actor<>auth.uid() OR previous.request<>req THEN RAISE EXCEPTION 'Different stock review.'; END IF;
     RETURN jsonb_build_object('operation',op);
   END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended('report location:'||location,0));
   SELECT * INTO p FROM public.products WHERE id=pid AND deleted_at IS NULL FOR UPDATE;
   IF NOT FOUND OR (public.product_available_in_catalogue(pid,location) IS NOT TRUE AND
      NOT EXISTS(SELECT FROM private.clearance_received_product_ids(ARRAY[location]) i WHERE i=pid))
   THEN RAISE EXCEPTION 'Product unavailable for this shop.' USING ERRCODE='42501'; END IF;
   SELECT * INTO r FROM private.size_counts WHERE product=pid AND branch=location AND ends_at IS NULL FOR UPDATE;
   at_time:=date_trunc('milliseconds',clock_timestamp());
   IF action='close' THEN
     IF r.operation IS NULL OR r.operation IS DISTINCT FROM (req->>'run')::uuid THEN
       RAISE EXCEPTION 'Size count changed. Refresh and review again.'; END IF;
     UPDATE private.size_counts SET ends_at=at_time WHERE operation=r.operation;
   ELSE
     IF r.operation IS NOT NULL OR p.barcode IS DISTINCT FROM req->>'barcode' OR
        p.stock_by_store IS NULL OR jsonb_typeof(p.stock_by_store)<>'object'
        OR EXISTS (SELECT FROM private.report_hidden_products WHERE product=pid AND branch=location)
        OR EXISTS (SELECT FROM private.report_visibility_periods WHERE product=pid AND branch=location
           AND superseded_by IS NULL AND (ends_at IS NULL OR ends_at>at_time)) THEN
       RAISE EXCEPTION 'Refresh Inventory and end any active or scheduled rule first.';
     END IF;
     IF jsonb_typeof(choices) IS DISTINCT FROM 'array' OR jsonb_array_length(choices) NOT BETWEEN 1 AND 201
        OR EXISTS(SELECT FROM jsonb_array_elements(choices) j WHERE
          jsonb_typeof(j->'code') IS DISTINCT FROM 'string' OR jsonb_typeof(j->'separate') IS DISTINCT FROM 'boolean'
          OR jsonb_typeof(j->'qty') IS DISTINCT FROM 'number' OR j->>'qty' !~ '^(0|[1-9][0-9]{0,8})$')
     THEN RAISE EXCEPTION 'Enter whole counts for every size.'; END IF;
     SELECT array_agg(v ORDER BY v) INTO expected FROM
       (SELECT ''::text v UNION ALL SELECT j->>'code' FROM jsonb_array_elements(coalesce(p.barcode_variants,'[]')) j) codes;
     SELECT array_agg(j->>'code' ORDER BY j->>'code'),sum((j->>'qty')::int)
        INTO provided,counted FROM jsonb_array_elements(choices) j;
     SELECT coalesce(sum(value::bigint),0) INTO stock FROM jsonb_each_text(coalesce(p.stock_by_store,'{}'))
        WHERE key=location OR (location ~* '^[0-9a-f]{8}-[0-9a-f-]{27}$' AND lower(key)=lower(location));
     IF provided IS DISTINCT FROM expected OR cardinality(expected)<>(SELECT count(DISTINCT lower(k)) FROM unnest(expected) k)
        OR stock<>counted OR nullif(btrim(p.barcode),'') IS NULL
        OR lower(p.barcode)=ANY(SELECT lower(k) FROM unnest(expected) k) THEN
       RAISE EXCEPTION 'Stock or size barcodes changed. Check the branch count again.';
     END IF;
     INSERT INTO private.size_counts(operation,branch,product,starts_at) VALUES(op,location,pid,at_time);
     INSERT INTO private.size_balances(run,code,opening,on_hand,remaining,separate)
       SELECT op,j->>'code',(j->>'qty')::int,(j->>'qty')::int,(j->>'qty')::int,(j->>'separate')::boolean
         FROM jsonb_array_elements(choices) j;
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
 RETURN (SELECT jsonb_agg(t || jsonb_build_object('sizePeriods',coalesce((
    SELECT jsonb_agg(jsonb_build_object('product',x.product,'run',x.operation,'from',x.starts_at,
      'until',x.ends_at,'review',x.review) || CASE WHEN managing AND x.ends_at IS NULL
        AND public.has_perm('can_adjust_stock') IS TRUE THEN jsonb_build_object('balances',(
         SELECT jsonb_agg(jsonb_build_object('code',code,'opening',opening,'onHand',on_hand,
          'remaining',remaining,'separate',separate) ORDER BY code) FROM private.size_balances WHERE run=x.operation))
        ELSE '{}'::jsonb END ORDER BY x.starts_at)
      FROM private.size_counts x WHERE x.branch=t->>'branch'
    ),'[]'::jsonb))) FROM jsonb_array_elements(result) t);
END $fn$;
CREATE OR REPLACE FUNCTION public.sales_report_visibility(req jsonb) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path=pg_catalog
RETURN private.sales_report_visibility(req);
REVOKE ALL ON FUNCTION private.sales_report_visibility(jsonb),public.sales_report_visibility(jsonb)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.sales_report_visibility(jsonb),public.sales_report_visibility(jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
