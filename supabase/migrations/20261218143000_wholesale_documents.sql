-- Additive. The migration runner owns the transaction. Private, online wholesale
-- records are read through the staff service only. Retail payments and shifts
-- are independent. A dispatched transfer is already the stock movement.
CREATE SCHEMA pos_wholesale;
REVOKE ALL ON SCHEMA pos_wholesale FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE pos_wholesale.rules (
  sender text NOT NULL, recipient text NOT NULL, treatment text NOT NULL CHECK (treatment IN ('wholesale','internal')),
  PRIMARY KEY(sender, recipient), CHECK (sender <> recipient)
);
CREATE TABLE pos_wholesale.operations (
  id uuid PRIMARY KEY, actor uuid NOT NULL, source text NOT NULL, command jsonb NOT NULL,
  receipt jsonb NOT NULL, posted timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE pos_wholesale.invoices (
  id uuid PRIMARY KEY, ref text UNIQUE NOT NULL, delivery text UNIQUE NOT NULL,
  source text NOT NULL, destination text, shipment uuid UNIQUE, issued timestamptz NOT NULL,
  treatment text NOT NULL CHECK (treatment IN ('wholesale','internal')),
  total bigint NOT NULL CHECK(total BETWEEN 0 AND 999999999999),
  snapshot jsonb NOT NULL,
  CHECK ((shipment IS NULL) = (destination IS NULL)),
  CHECK (treatment <> 'internal' OR shipment IS NOT NULL)
);
CREATE INDEX wholesale_source_date ON pos_wholesale.invoices(source,issued DESC,id);
CREATE INDEX wholesale_destination ON pos_wholesale.invoices(destination) WHERE destination IS NOT NULL;
CREATE TABLE pos_wholesale.collections (
  id uuid PRIMARY KEY, invoice_id uuid NOT NULL REFERENCES pos_wholesale.invoices(id),
  source text NOT NULL, received timestamptz NOT NULL, amount bigint NOT NULL CHECK(amount > 0),
  method text NOT NULL CHECK(method IN ('cash','bank','card')), reference text NOT NULL, detail jsonb NOT NULL
);
CREATE INDEX wholesale_payment_parent ON pos_wholesale.collections(invoice_id,received);
CREATE UNIQUE INDEX wholesale_reference ON pos_wholesale.collections(source,method,coalesce(detail->>'accountId',''),lower(reference))
  WHERE method <> 'cash';
ALTER TABLE pos_wholesale.rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_wholesale.operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_wholesale.invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_wholesale.collections ENABLE ROW LEVEL SECURITY;
CREATE SEQUENCE pos_wholesale.document_numbers;
REVOKE ALL ON ALL TABLES IN SCHEMA pos_wholesale FROM PUBLIC, anon, authenticated, service_role;

-- Append-only invoice and receipt facts are the wholesale subledger. A single
-- open amount drives both sides of an inter-cluster sale. Internal documents
-- have a reference value only and never enter the sales or payable totals.
CREATE VIEW pos_wholesale.balances AS
SELECT i.id,i.source,i.destination,i.total,coalesce(sum(c.amount),0) AS paid,
  i.total-coalesce(sum(c.amount),0) AS due
FROM pos_wholesale.invoices i LEFT JOIN pos_wholesale.collections c ON c.invoice_id=i.id
WHERE i.treatment='wholesale' GROUP BY i.id;

CREATE FUNCTION pos_wholesale.paper(p_id uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$
  SELECT i.snapshot || jsonb_build_object('collections',coalesce((
    SELECT jsonb_agg(c.detail ORDER BY c.received,c.id) FROM pos_wholesale.collections c WHERE c.invoice_id=i.id
  ),'[]')) FROM pos_wholesale.invoices i WHERE i.id=p_id
$fn$;

CREATE FUNCTION pos_wholesale.location(s public.stores) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$
  SELECT jsonb_build_object('id',s.id,'name',s.name,'cluster',coalesce(s.group_id,''),
    'address',coalesce(s.address,''),'phone',coalesce(s.phone,''))
$fn$;
CREATE FUNCTION pos_wholesale.product(p public.products) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$
  SELECT jsonb_build_object('id',p.id,'name',p.name,'sku',coalesce(p.sku,''),'barcode',coalesce(p.barcode,''),
    'retail',p.selling_price*100)
$fn$;
CREATE FUNCTION pos_wholesale.available(p public.products, branch text) RETURNS integer LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$
  SELECT coalesce((p.stock_by_store->>branch)::int,0)-coalesce((
    SELECT sum((item->>'qty')::int)::integer FROM public.bookings b CROSS JOIN LATERAL jsonb_array_elements(b.lines) item
    WHERE b.store_id=branch AND b.status='active' AND item->>'productId'=p.id::text
      AND NOT coalesce((item->>'credit')::boolean,false)),0)
$fn$;

CREATE FUNCTION pos_wholesale.options(p_store text,cluster_id text) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $fn$
DECLARE accounts jsonb; machines jsonb;
BEGIN
  SELECT coalesce(
    (SELECT value FROM public.settings_scoped WHERE scope='GLOBAL' AND scope_id='' AND key='pos_field:integration_settings'),
    (SELECT integration_settings FROM public.pos_settings WHERE id=1)
  )->'paymentAccounts' INTO accounts;
  IF NOT EXISTS(SELECT 1 FROM public.settings_locks WHERE section='paymentAccounts' AND locked) THEN
    SELECT coalesce((SELECT patch#>'{integrations,paymentAccounts}' FROM public.settings_overrides
      WHERE section='paymentAccounts' AND patch#>'{integrations,paymentAccounts}' IS NOT NULL
        AND ((scope='BRANCH' AND scope_id=p_store) OR (scope='CLUSTER' AND scope_id=nullif(cluster_id,'')))
      ORDER BY CASE WHEN scope='BRANCH' THEN 0 ELSE 1 END LIMIT 1),accounts) INTO accounts;
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',a->>'id','name',btrim(a->>'name'),
    'bankName',btrim(coalesce(a->>'bankName','')),'acceptedCards',coalesce(a->'acceptedCards','[]'::jsonb)) ORDER BY ord),'[]')
    INTO machines FROM jsonb_array_elements(coalesce(accounts,'[]')) WITH ORDINALITY AS acc(a,ord)
    WHERE a->'active'='true'::jsonb AND a->>'type'='card_machine' AND btrim(a->>'name')<>'' AND btrim(a->>'id')<>''
      AND (coalesce(jsonb_array_length(a->'storeIds'),0)=0 OR EXISTS(
        SELECT 1 FROM jsonb_array_elements_text(a->'storeIds') AS t(branch)
        WHERE branch=p_store OR (p_store ~* '^[a-f0-9]{8}-([a-f0-9]{4}-){3}[a-f0-9]{12}$' AND lower(branch)=lower(p_store))));
  RETURN machines;
END $fn$;

CREATE FUNCTION pos_wholesale.register(p_store text, term text, page_start int, unrestricted boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $fn$
DECLARE papers jsonb; moves jsonb; report jsonb; pairs jsonb; groups jsonb;
BEGIN
  SELECT coalesce(jsonb_agg(pos_wholesale.paper(x.id) ORDER BY x.issued DESC,x.id),'[]') INTO papers
  FROM (SELECT i.id,i.issued FROM pos_wholesale.invoices i
    WHERE i.source=p_store AND strpos(lower(concat_ws(' ',i.ref,i.delivery,i.snapshot->>'customer',
      i.snapshot->>'description',i.snapshot->>'shipmentRef')),lower(term))>0
    ORDER BY i.issued DESC,i.id LIMIT 26 OFFSET page_start) x;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.id,'reference',x.ref,'origin',x.origin,
    'destination',x.dest,'at',x.dispatched_at,'issued',pos_wholesale.paper(x.paper_id),
    'lines',(SELECT jsonb_agg(jsonb_build_object('productId',t.product_id,'quantity',t.quantity_dispatched,
      'product',pos_wholesale.product(p)) ORDER BY t.id)
      FROM public.stock_transfer_items t JOIN public.products p ON p.id=t.product_id
      WHERE t.transfer_id=x.id AND t.quantity_dispatched>0)) ORDER BY x.dispatched_at DESC,x.id),'[]') INTO moves
  FROM (SELECT m.id,m.ref,pos_wholesale.location(s) origin,pos_wholesale.location(d) dest,m.dispatched_at,i.id paper_id
    FROM public.stock_transfers m JOIN public.stores s ON s.id=m.from_store_id JOIN public.stores d ON d.id=m.to_store_id
    LEFT JOIN pos_wholesale.invoices i ON i.shipment=m.id
    WHERE m.kind='transfer' AND m.from_store_id=p_store AND m.status IN ('dispatched','received','completed','completed_with_discrepancy')
      AND nullif(m.dispatched_at,'') IS NOT NULL AND s.group_id<>d.group_id
      AND m.from_group_id=s.group_id AND m.to_group_id=d.group_id
      AND EXISTS(SELECT 1 FROM public.stock_transfer_items t WHERE t.transfer_id=m.id AND t.quantity_dispatched>0)
      AND strpos(lower(concat_ws(' ',m.ref,s.name,d.name,i.ref,i.delivery)),lower(term))>0
    ORDER BY m.dispatched_at DESC,m.id LIMIT 26 OFFSET page_start) x;
  SELECT jsonb_build_object('sales',coalesce(sum(total) FILTER(WHERE source=p_store),0),
    'collected',coalesce(sum(paid) FILTER(WHERE source=p_store),0),
    'outstanding',coalesce(sum(due) FILTER(WHERE source=p_store),0),
    'payable',coalesce(sum(due) FILTER(WHERE destination=p_store),0)) INTO report
  FROM pos_wholesale.balances WHERE source=p_store OR destination=p_store;
  SELECT coalesce(jsonb_agg(jsonb_build_object('from',sender,'to',recipient,'mode',treatment)),'[]') INTO pairs
    FROM pos_wholesale.rules WHERE unrestricted OR sender=(SELECT group_id FROM public.stores WHERE id=p_store);
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) ORDER BY name,id),'[]') INTO groups
    FROM public.store_groups WHERE unrestricted AND is_active AND archived_at IS NULL;
  RETURN jsonb_build_object('documents',papers-25,'shipments',moves-25,'more',jsonb_array_length(papers)>25
    OR jsonb_array_length(moves)>25,'report',report,'rules',pairs,'clusters',groups,'mayEditRules',unrestricted);
END $fn$;

CREATE FUNCTION public.pos_wholesale_v1(p_actor uuid,p_scope text,p_command jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
<<work>>
DECLARE
  branch text:=p_command->>'source'; action_name text:=p_command->>'action';
  op uuid:=(p_command->>'operationId')::uuid; linked uuid:=(p_command->>'shipmentId')::uuid;
  treatment text:=p_command->>'mode'; term text:=btrim(p_command->>'query');
  staff public.app_users; origin public.stores; destination public.stores; dispatch public.stock_transfers;
  product_row public.products; saved pos_wholesale.operations; bill pos_wholesale.invoices;
  payment jsonb:=p_command->'payment'; machines jsonb; machine jsonb; received bigint;
  line jsonb; qty integer; retail numeric; unit numeric; value_in numeric; net numeric:=0;
  product_key uuid; movement uuid; entries jsonb:='[]'; units integer; expected int;
  sender text; recipient text; prior text; invoice_id uuid; sequence_text text; number_text text;
  doc jsonb; result_value jsonb; at_time timestamptz:=clock_timestamp();
BEGIN
  SELECT * INTO staff FROM public.app_users WHERE id=p_actor AND is_active FOR SHARE;
  IF NOT FOUND OR NOT coalesce(staff.role::text='admin' OR staff.role_slug='admin',false)
    OR (p_scope IS NOT NULL AND p_scope IS DISTINCT FROM branch)
    OR (nullif(staff.store_id,'') IS NOT NULL AND staff.store_id IS DISTINCT FROM branch)
    OR (action_name='rule' AND (p_scope IS NOT NULL OR nullif(staff.store_id,'') IS NOT NULL))
    THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
  SELECT * INTO origin FROM public.stores WHERE id=branch AND is_active AND archived_at IS NULL AND deleted_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Wholesale · Check your dispatch location.'; END IF;
  IF action_name='products' AND length(term) BETWEEN 1 AND 120 THEN
    SELECT coalesce(jsonb_agg(x.detail ORDER BY x.priority,x.name,x.id),'[]') INTO result_value FROM (
      SELECT p.id,p.name,CASE WHEN term IN (p.sku,p.barcode) THEN 0 ELSE 1 END priority,
        pos_wholesale.product(p)||jsonb_build_object('available',a.units) detail
      FROM public.products p CROSS JOIN LATERAL (SELECT pos_wholesale.available(p,branch) units) a
      WHERE p.deleted_at IS NULL AND NOT p.is_archived AND p.selling_price=round(p.selling_price,2)
        AND strpos(lower(concat_ws(' ',p.name,p.sku,p.barcode)),lower(term))>0
        AND public.product_available_in_catalogue(p.id,branch) AND a.units>0
      ORDER BY priority,p.name,p.id LIMIT 20) x;
    RETURN jsonb_build_object('result',result_value);
  ELSIF action_name='load' AND (p_command->>'offset')::integer BETWEEN 0 AND 1000000 AND length(term)<=120 THEN
    RETURN jsonb_build_object('result',pos_wholesale.register(branch,term,(p_command->>'offset')::int,
      p_scope IS NULL AND nullif(staff.store_id,'') IS NULL)||jsonb_build_object(
        'source',pos_wholesale.location(origin),'machines',pos_wholesale.options(branch,origin.group_id)));
  END IF;
  IF op IS NULL OR action_name IS NULL OR action_name NOT IN ('issue','collect','rule')
    THEN RAISE EXCEPTION 'Wholesale · Invalid operation.'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(op::text,409));
  SELECT * INTO saved FROM pos_wholesale.operations WHERE id=op;
  IF FOUND THEN
    IF saved.actor<>p_actor OR saved.source<>branch OR saved.command IS DISTINCT FROM p_command
      THEN RAISE EXCEPTION 'Wholesale · A different operation already uses this ID.'; END IF;
    RETURN jsonb_build_object('result',saved.receipt);
  END IF;
  IF action_name='rule' OR linked IS NOT NULL THEN
    IF action_name='rule' THEN
      sender:=p_command->>'from'; recipient:=p_command->>'to';
    ELSE
      SELECT * INTO dispatch FROM public.stock_transfers WHERE id=linked AND from_store_id=branch
        AND kind='transfer' AND status IN ('dispatched','received','completed','completed_with_discrepancy')
        AND nullif(dispatched_at,'') IS NOT NULL FOR UPDATE;
      IF NOT FOUND OR EXISTS(SELECT 1 FROM pos_wholesale.invoices WHERE shipment=linked)
        THEN RAISE EXCEPTION 'Wholesale · Check the dispatch. It may already be invoiced.'; END IF;
      SELECT * INTO destination FROM public.stores WHERE id=dispatch.to_store_id AND is_active
        AND archived_at IS NULL AND deleted_at IS NULL FOR SHARE;
      IF NOT FOUND OR destination.name IS DISTINCT FROM p_command->>'customer' OR
        destination.group_id IS DISTINCT FROM dispatch.to_group_id OR origin.group_id IS DISTINCT FROM dispatch.from_group_id
        THEN RAISE EXCEPTION 'Wholesale · Check the receiving location.'; END IF;
      sender:=origin.group_id; recipient:=destination.group_id;
      PERFORM 1 FROM public.stock_transfer_items WHERE transfer_id=linked FOR SHARE;
      SELECT count(*) INTO expected FROM public.stock_transfer_items WHERE transfer_id=linked AND quantity_dispatched>0;
    END IF;
    IF (SELECT count(*) FROM public.store_groups WHERE id IN (sender,recipient) AND is_active AND archived_at IS NULL)<>2
      THEN RAISE EXCEPTION 'Wholesale · Choose two different active clusters.'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(jsonb_build_array(sender,recipient)::text,410));
    SELECT r.treatment INTO prior FROM pos_wholesale.rules r WHERE r.sender=work.sender AND r.recipient=work.recipient;
    IF prior IS DISTINCT FROM (CASE WHEN action_name='rule' THEN p_command->>'previous' ELSE p_command->>'defaultMode' END)
      THEN RAISE EXCEPTION 'Wholesale · The cluster rule changed. Reload and review.'; END IF;
  END IF;
  IF action_name='rule' THEN
    INSERT INTO pos_wholesale.rules VALUES(sender,recipient,treatment)
      ON CONFLICT ON CONSTRAINT rules_pkey DO UPDATE SET treatment=excluded.treatment;
    result_value:=jsonb_build_object('from',sender,'to',recipient,'mode',treatment);
  ELSIF action_name='issue' THEN
    IF treatment IS NULL OR treatment NOT IN ('internal','wholesale') OR (linked IS NULL AND treatment<>'wholesale')
      OR coalesce(length(btrim(p_command->>'customer')),0) NOT BETWEEN 1 AND 180
      OR jsonb_typeof(p_command->'entries') IS DISTINCT FROM 'array'
      OR jsonb_array_length(p_command->'entries') NOT BETWEEN 1 AND 500
      OR (linked IS NOT NULL AND (prior IS NULL OR jsonb_array_length(p_command->'entries')<>expected))
      OR (SELECT count(DISTINCT (v->>'productId')::uuid) FROM jsonb_array_elements(p_command->'entries') v)
          <>jsonb_array_length(p_command->'entries')
      THEN RAISE EXCEPTION 'Wholesale · Check the customer, products and quantities.'; END IF;
    sequence_text:=nextval('pos_wholesale.document_numbers')::text;
    number_text:=(CASE WHEN treatment='internal' THEN 'IT-' ELSE 'WH-' END)||sequence_text;
    -- Lock in product order, preserve the customer's line order on the invoice.
    PERFORM p.id FROM public.products p JOIN jsonb_array_elements(p_command->'entries') l ON (l->>'productId')::uuid=p.id
      ORDER BY p.id FOR UPDATE OF p;
    FOR line IN SELECT * FROM jsonb_array_elements(p_command->'entries') LOOP
      product_key:=(line->>'productId')::uuid;
      SELECT * INTO product_row FROM public.products WHERE id=product_key;
      IF NOT FOUND OR (linked IS NULL AND (product_row.is_archived OR product_row.deleted_at IS NOT NULL OR
            public.product_available_in_catalogue(product_key,branch) IS NOT TRUE))
        THEN RAISE EXCEPTION 'Wholesale · Product unavailable at this location.'; END IF;
      retail:=product_row.selling_price*100;
      IF retail IS NULL OR retail<>trunc(retail) OR retail NOT BETWEEN 0 AND 999999999999
        OR retail IS DISTINCT FROM (line->>'retail')::numeric
        THEN RAISE EXCEPTION 'Wholesale · Selling price changed. Review this product again.'; END IF;
      IF coalesce(line->>'quantity','') !~ '^[1-9][0-9]{0,6}$' OR (line->>'quantity')::int>1000000
        OR coalesce(line->>'value','') !~ '^[0-9]{1,10}(\.[0-9]{1,2})?$'
        OR coalesce(line->>'method','') NOT IN ('price','discount')
        THEN RAISE EXCEPTION 'Wholesale · Check quantity and price.'; END IF;
      qty:=(line->>'quantity')::int;
      value_in:=(line->>'value')::numeric;
      IF line->>'method'='discount' AND value_in>100 THEN RAISE EXCEPTION 'Wholesale · Check the discount.'; END IF;
      unit:=CASE WHEN line->>'method'='price' THEN value_in*100 ELSE round(retail*(100-value_in)/100) END;
      net:=net+unit*qty;
      IF net>999999999999 THEN RAISE EXCEPTION 'Wholesale · Invoice total is too large.'; END IF;
      IF linked IS NULL THEN
        units:=pos_wholesale.available(product_row,branch);
        IF units<qty THEN RAISE EXCEPTION 'Wholesale · Insufficient available stock.'; END IF;
        movement:=gen_random_uuid();
        IF public.stock_apply_delta(movement,product_key,branch,-qty) IS DISTINCT FROM
           (product_row.stock_by_store->>branch)::int-qty
          THEN RAISE EXCEPTION 'Wholesale · Could not verify stock.'; END IF;
        INSERT INTO public.item_activity_logs(id,product_id,store_id,activity_type,reference,quantity_delta,staff_name,note,
          product_name,sku,barcode,stock_before,stock_after)
          VALUES(movement,product_key,branch,'sale',number_text,-qty,staff.full_name,'Wholesale invoice',
            product_row.name,product_row.sku,product_row.barcode,(product_row.stock_by_store->>branch)::int,
            (product_row.stock_by_store->>branch)::int-qty);
      ELSIF NOT EXISTS (SELECT 1 FROM public.stock_transfer_items i WHERE i.transfer_id=linked
        AND i.product_id=product_key AND i.quantity_dispatched=qty)
        THEN RAISE EXCEPTION 'Wholesale · Quantities must match the dispatch.'; END IF;
      entries:=entries||jsonb_build_array(line||jsonb_build_object('product',pos_wholesale.product(product_row),
        'unit',unit,'amount',unit*qty,'movementId',movement));
    END LOOP;
    invoice_id:=op;
    doc:=jsonb_build_object('id',op,'reference',number_text,'delivery','DO-'||sequence_text,
      'origin',pos_wholesale.location(origin),'customer',p_command->>'customer','address',p_command->>'address',
      'description',p_command->>'description','shipmentId',linked,'shipmentRef',dispatch.ref,'destinationId',destination.id,
      'mode',treatment,'issuedAt',at_time,'operator',staff.full_name,'lines',entries,'total',net);
    INSERT INTO pos_wholesale.invoices VALUES(op,number_text,'DO-'||sequence_text,branch,destination.id,linked,at_time,treatment,net,doc);
  ELSE
    invoice_id:=(p_command->>'invoiceId')::uuid;
    IF payment IS NULL THEN RAISE EXCEPTION 'Wholesale · Enter the collection.'; END IF;
  END IF;
  IF payment IS NOT NULL THEN
    SELECT * INTO bill FROM pos_wholesale.invoices i WHERE i.id=invoice_id AND i.source=branch AND i.treatment='wholesale' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Wholesale · This invoice cannot receive payments.'; END IF;
    SELECT bill.total-coalesce(sum(c.amount),0) INTO net FROM pos_wholesale.collections c WHERE c.invoice_id=work.invoice_id;
    IF coalesce(payment->>'amount','') !~ '^[1-9][0-9]{0,11}$' OR (payment->>'amount')::bigint>net
      OR coalesce(payment->>'method','') NOT IN ('cash','bank','card')
      OR (payment->>'method'<>'cash' AND coalesce(btrim(payment->>'reference'),'')='')
      THEN RAISE EXCEPTION 'Wholesale · Check the balance, amount and payment reference.'; END IF;
    received:=(payment->>'amount')::bigint;
    IF payment->>'method'='card' THEN
      machines:=pos_wholesale.options(branch,origin.group_id);
      SELECT value INTO machine FROM jsonb_array_elements(machines) WHERE value->>'id'=payment->>'accountId';
      IF NOT FOUND OR (jsonb_array_length(machine->'acceptedCards')>0 AND
        coalesce((machine->'acceptedCards') ? (payment->>'cardType'),false)=false)
        OR (jsonb_array_length(machine->'acceptedCards')=0 AND payment ? 'cardType')
        THEN RAISE EXCEPTION 'Wholesale · Select a configured card machine and card type.'; END IF;
      payment:=payment||jsonb_build_object('machine',concat_ws(' · ',machine->>'name',nullif(machine->>'bankName','')));
    ELSIF payment ? 'accountId' OR payment ? 'cardType' THEN RAISE EXCEPTION 'Wholesale · Check payment method.';
    END IF;
    INSERT INTO pos_wholesale.collections VALUES(op,invoice_id,branch,at_time,received,payment->>'method',
      btrim(payment->>'reference'),payment||jsonb_build_object('id',op,'at',at_time,'operator',staff.full_name));
  END IF;
  IF invoice_id IS NOT NULL THEN result_value:=pos_wholesale.paper(invoice_id); END IF;
  INSERT INTO pos_wholesale.operations(id,actor,source,command,receipt) VALUES(op,p_actor,branch,p_command,result_value);
  RETURN jsonb_build_object('result',result_value);
END $fn$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA pos_wholesale FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pos_wholesale_v1(uuid,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pos_wholesale_v1(uuid,text,jsonb) TO service_role;
NOTIFY pgrst, 'reload schema';
