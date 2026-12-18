-- The runner owns the transaction. No till is enrolled by installing this file.
-- Allocation is an availability hold. Only an accepted issue changes physical stock.
CREATE TABLE pos_wholesale.till_grants (
  id uuid PRIMARY KEY, branch text NOT NULL, terminal uuid NOT NULL, registration text NOT NULL,
  installation uuid NOT NULL, actor uuid NOT NULL, request jsonb NOT NULL, receipt jsonb NOT NULL,
  issued timestamptz NOT NULL DEFAULT now(), closed timestamptz
);
CREATE TABLE pos_wholesale.till_units (
  grant_id uuid NOT NULL REFERENCES pos_wholesale.till_grants(id),
  product_id uuid NOT NULL REFERENCES public.products(id), branch text NOT NULL,
  allocated integer NOT NULL CHECK(allocated>0), remaining integer NOT NULL CHECK(remaining>=0 AND remaining<=allocated),
  PRIMARY KEY(grant_id,product_id)
);
CREATE INDEX wholesale_remaining_stock ON pos_wholesale.till_units(product_id,branch) WHERE remaining>0;
CREATE TABLE pos_wholesale.till_numbers (
  grant_id uuid NOT NULL REFERENCES pos_wholesale.till_grants(id),
  number bigint PRIMARY KEY, operation_id uuid UNIQUE
);
ALTER TABLE pos_wholesale.till_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_wholesale.till_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_wholesale.till_numbers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pos_wholesale.till_grants,pos_wholesale.till_units,pos_wholesale.till_numbers FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION pos_wholesale.held(product uuid, location text) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$
  SELECT coalesce(sum(remaining),0)::int FROM pos_wholesale.till_units WHERE product_id=product
    AND branch=location AND remaining>0
$fn$;

CREATE OR REPLACE FUNCTION pos_wholesale.available(p public.products, branch text) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$
  SELECT coalesce((p.stock_by_store->>branch)::int,0)-pos_wholesale.held(p.id,branch)-coalesce((
    SELECT sum((item->>'qty')::int)::integer FROM public.bookings b CROSS JOIN LATERAL jsonb_array_elements(b.lines) item
    WHERE b.store_id=branch AND b.status='active' AND item->>'productId'=p.id::text
      AND NOT coalesce((item->>'credit')::boolean,false)),0)
$fn$;

-- All debits use the product row lock, including posted adjustments,
-- transfer dispatches and retail checkout. No reservation expires by time.
CREATE FUNCTION pos_wholesale.protect_units() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog AS $fn$
DECLARE location text;
BEGIN
  FOR location IN SELECT DISTINCT u.branch FROM pos_wholesale.till_units u
    WHERE u.product_id=OLD.id AND u.remaining>0 LOOP
    IF TG_OP='DELETE' OR NEW.is_archived OR NEW.deleted_at IS NOT NULL
      OR coalesce((NEW.stock_by_store->>location)::int,0)<pos_wholesale.held(OLD.id,location)
      OR (NEW.stock_quantity<OLD.stock_quantity AND NEW.stock_by_store IS NOT DISTINCT FROM OLD.stock_by_store)
      THEN RAISE EXCEPTION 'Wholesale · Stock is reserved for a registered till.'; END IF;
  END LOOP;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER wholesale_till_stock_floor AFTER UPDATE OF stock_by_store,stock_quantity,is_archived,deleted_at OR DELETE
ON public.products FOR EACH ROW EXECUTE FUNCTION pos_wholesale.protect_units();

CREATE FUNCTION pos_wholesale.protect_bookings() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog AS $fn$
DECLARE p public.products;
BEGIN
  IF NEW.status='active' AND EXISTS (SELECT 1 FROM pos_wholesale.till_units WHERE branch=NEW.store_id AND remaining>0) THEN
    FOR p IN SELECT * FROM public.products WHERE id IN (
      SELECT CASE WHEN item->>'productId' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN (item->>'productId')::uuid END FROM jsonb_array_elements(NEW.lines) item
      WHERE NOT coalesce((item->>'credit')::boolean,false)
    ) ORDER BY id FOR UPDATE LOOP
      IF pos_wholesale.held(p.id,NEW.store_id)>0 AND pos_wholesale.available(p,NEW.store_id)<0
        THEN RAISE EXCEPTION 'Wholesale · Stock is reserved for a registered till.'; END IF;
    END LOOP;
  END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER wholesale_booking_floor AFTER INSERT OR UPDATE OF lines,status,store_id
ON public.bookings FOR EACH ROW EXECUTE FUNCTION pos_wholesale.protect_bookings();

-- Private storage boundary. Only a verified, compatible fleet may be
-- admitted by the online reservation service. No Data API access.
CREATE FUNCTION pos_wholesale.reserve(p_id uuid,p_actor uuid,p_branch text,p_terminal uuid,
  p_installation uuid,p_items jsonb,p_count int) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
DECLARE
  prior pos_wholesale.till_grants; registration_key text; lines jsonb:='[]'; product_row public.products;
  line jsonb; numbers jsonb; answer jsonb; request_body jsonb; qty int; origin public.stores;
BEGIN
  IF p_installation IS NULL OR p_id IS NULL OR p_count IS NULL OR p_count NOT BETWEEN 1 AND 100
     OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 500
     OR (SELECT count(DISTINCT (x->>'productId')::uuid) FROM jsonb_array_elements(p_items) x)<>jsonb_array_length(p_items)
    THEN RAISE EXCEPTION 'Invalid reservation'; END IF;
  PERFORM 1 FROM public.app_users WHERE id=p_actor AND is_active AND (role::text='admin' OR role_slug='admin')
    AND (nullif(store_id,'') IS NULL OR store_id=p_branch) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
  SELECT * INTO origin FROM public.stores WHERE id=p_branch AND is_active AND deleted_at IS NULL AND archived_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Branch unavailable'; END IF;
  SELECT encode(sha256(convert_to(jsonb_build_array(id,claimed_by_device,extract(epoch FROM claimed_at),
    extract(epoch FROM activated_at))::text,'utf8')),'hex') INTO registration_key
    FROM public.terminal_tokens WHERE id=p_terminal AND location_id=p_branch AND platform='pc'
      AND status IN ('active','used') AND revoked_at IS NULL AND replaced_by IS NULL AND claimed_at IS NOT NULL
      AND nullif(claimed_by_device,'') IS NOT NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Registered till required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_id::text,415));
  request_body:=jsonb_build_object('items',p_items,'count',p_count);
  SELECT * INTO prior FROM pos_wholesale.till_grants WHERE id=p_id;
  IF FOUND THEN
    IF prior.actor<>p_actor OR prior.branch<>p_branch OR prior.terminal<>p_terminal OR prior.installation<>p_installation
       OR prior.registration<>registration_key OR prior.request<>request_body OR prior.closed IS NOT NULL
      THEN RAISE EXCEPTION 'Reservation conflict'; END IF;
    RETURN prior.receipt;
  END IF;
  FOR line IN SELECT x FROM jsonb_array_elements(p_items) x ORDER BY (x->>'productId')::uuid LOOP
    IF coalesce(line->>'quantity','') !~ '^[1-9][0-9]{0,5}$' THEN RAISE EXCEPTION 'Invalid units'; END IF;
    qty:=(line->>'quantity')::int;
    SELECT * INTO product_row FROM public.products WHERE id=(line->>'productId')::uuid
      AND NOT is_archived AND deleted_at IS NULL FOR UPDATE;
    IF NOT FOUND OR public.product_available_in_catalogue(product_row.id,p_branch) IS NOT TRUE
       OR product_row.selling_price<>round(product_row.selling_price,2)
       OR pos_wholesale.available(product_row,p_branch)<qty
      THEN RAISE EXCEPTION 'Insufficient unreserved stock'; END IF;
    lines:=lines||jsonb_build_array(pos_wholesale.product(product_row)||jsonb_build_object('quantity',qty));
  END LOOP;
  SELECT jsonb_agg(nextval('pos_wholesale.document_numbers')::text) INTO numbers FROM generate_series(1,p_count);
  answer:=jsonb_build_object('id',p_id,'terminal',p_terminal,'installation',p_installation,'registration',registration_key,
    'actor',p_actor,'origin',pos_wholesale.location(origin),'numbers',numbers,'items',lines,
    'machines',pos_wholesale.options(p_branch,origin.group_id));
  INSERT INTO pos_wholesale.till_grants(id,branch,terminal,registration,installation,actor,request,receipt)
    VALUES(p_id,p_branch,p_terminal,registration_key,p_installation,p_actor,request_body,answer);
  INSERT INTO pos_wholesale.till_units SELECT p_id,(v->>'id')::uuid,p_branch,(v->>'quantity')::int,(v->>'quantity')::int
    FROM jsonb_array_elements(lines) v;
  INSERT INTO pos_wholesale.till_numbers(grant_id,number) SELECT p_id,n::bigint FROM jsonb_array_elements_text(numbers) n;
  RETURN answer;
END $fn$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA pos_wholesale FROM PUBLIC,anon,authenticated,service_role;

-- Preserve the exact online entry point while sharing a single posting path.
DO $guard$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid=to_regprocedure('public.pos_wholesale_v1(uuid,text,jsonb)')
    AND md5(replace(prosrc,chr(13)||chr(10),chr(10)))='6b8f0f50be8236330ee00f0130366d03')
    THEN RAISE EXCEPTION 'Check the existing wholesale posting function'; END IF;
END $guard$;
CREATE FUNCTION pos_wholesale.process(p_actor uuid,p_scope text,p_command jsonb,p_frozen jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
<<work>>
DECLARE
  entitlement pos_wholesale.till_grants; token_match text; allocated jsonb;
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
  IF p_frozen IS NOT NULL THEN
    IF action_name IS DISTINCT FROM 'issue' OR linked IS NOT NULL OR treatment IS DISTINCT FROM 'wholesale'
      OR p_scope IS DISTINCT FROM branch OR op IS NULL OR payment IS NOT NULL AND payment->>'method' NOT IN ('bank','cash','card')
      THEN RAISE EXCEPTION 'Invalid offline transaction'; END IF;
    SELECT * INTO entitlement FROM pos_wholesale.till_grants g WHERE id=(p_frozen->>'grantId')::uuid
      AND terminal=(p_frozen->>'terminal')::uuid AND installation=(p_frozen->>'installation')::uuid
      AND registration=p_frozen->>'registration' AND actor=p_actor AND g.branch=work.branch FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Unknown allocation'; END IF;
    SELECT encode(sha256(convert_to(jsonb_build_array(id,claimed_by_device,extract(epoch FROM claimed_at),
      extract(epoch FROM activated_at))::text,'utf8')),'hex') INTO token_match FROM public.terminal_tokens
      WHERE id=entitlement.terminal AND location_id=branch AND platform='pc' AND status IN ('used','active')
      AND revoked_at IS NULL AND replaced_by IS NULL FOR SHARE;
    IF entitlement.registration IS DISTINCT FROM token_match THEN RAISE EXCEPTION 'Registration changed'; END IF;
    p_command:=p_command||jsonb_build_object('offline',p_frozen);
    sequence_text:=p_frozen->>'number';
    at_time:=(p_frozen->>'issuedAt')::timestamptz;
    IF at_time IS NULL OR NOT isfinite(at_time) OR at_time<entitlement.issued-interval '5 minutes'
      OR at_time>clock_timestamp()+interval '5 minutes' THEN RAISE EXCEPTION 'Check offline issue time'; END IF;
  ELSIF p_command ? 'offline' THEN RAISE EXCEPTION 'Unexpected offline proof';
  END IF;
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
    IF p_frozen IS NULL THEN
      sequence_text:=nextval('pos_wholesale.document_numbers')::text;
    ELSE
      IF entitlement.closed IS NOT NULL THEN RAISE EXCEPTION 'Allocation closed'; END IF;
      UPDATE pos_wholesale.till_numbers SET operation_id=op
        WHERE grant_id=entitlement.id AND number::text=sequence_text AND operation_id IS NULL;
      IF NOT FOUND THEN RAISE EXCEPTION 'Number unavailable'; END IF;
    END IF;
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
      IF p_frozen IS NOT NULL THEN
        SELECT v INTO allocated FROM jsonb_array_elements(entitlement.receipt->'items') v WHERE v->>'id'=product_key::text;
        IF NOT FOUND THEN RAISE EXCEPTION 'Unallocated product'; END IF;
        retail:=(allocated->>'retail')::numeric;
      END IF;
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
        IF p_frozen IS NOT NULL THEN
          UPDATE pos_wholesale.till_units SET remaining=remaining-qty
            WHERE grant_id=entitlement.id AND product_id=product_key AND remaining>=qty;
          IF NOT FOUND THEN RAISE EXCEPTION 'Insufficient reserved stock'; END IF;
        END IF;
        units:=pos_wholesale.available(product_row,branch);
        IF units<qty THEN RAISE EXCEPTION 'Wholesale · Insufficient available stock.'; END IF;
        movement:=CASE WHEN p_frozen IS NULL THEN gen_random_uuid()
          ELSE (p_frozen->'movements'->>product_key::text)::uuid END;
        IF movement IS NULL THEN RAISE EXCEPTION 'Missing movement proof'; END IF;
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
      entries:=entries||jsonb_build_array(line||jsonb_build_object('product',coalesce(allocated-'quantity',pos_wholesale.product(product_row)),
        'unit',unit,'amount',unit*qty,'movementId',movement));
    END LOOP;
    invoice_id:=op;
    doc:=jsonb_build_object('id',op,'reference',number_text,'delivery','DO-'||sequence_text,
      'origin',coalesce(entitlement.receipt->'origin',pos_wholesale.location(origin)),'customer',p_command->>'customer','address',p_command->>'address',
      'description',p_command->>'description','shipmentId',linked,'shipmentRef',dispatch.ref,'destinationId',destination.id,
      'mode',treatment,'issuedAt',at_time,'operator',staff.full_name,'lines',entries,'total',net);
    IF p_frozen IS NOT NULL AND net IS DISTINCT FROM (p_frozen->>'total')::numeric
      THEN RAISE EXCEPTION 'Price verification failed'; END IF;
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

REVOKE ALL ON FUNCTION pos_wholesale.process(uuid,text,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION public.pos_wholesale_v1(p_actor uuid,p_scope text,p_command jsonb) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
  SELECT pos_wholesale.process(p_actor,p_scope,p_command,NULL)
$fn$;
REVOKE ALL ON FUNCTION public.pos_wholesale_v1(uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pos_wholesale_v1(uuid,text,jsonb) TO service_role;

-- Prepare before allocation. Each PC signs its own durable floor after
-- uploading earlier work. A version or a recent presence write is insufficient.
CREATE TABLE pos_wholesale.till_plans (
 id uuid PRIMARY KEY, branch text NOT NULL, actor uuid NOT NULL, terminal uuid NOT NULL,
 installation uuid NOT NULL, items jsonb NOT NULL, slots integer NOT NULL CHECK(slots BETWEEN 1 AND 100),
 cohort jsonb NOT NULL, acknowledged jsonb NOT NULL DEFAULT '{}', closed timestamptz
);
ALTER TABLE pos_wholesale.till_plans ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pos_wholesale.till_plans FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX wholesale_open_plans ON pos_wholesale.till_plans(branch) WHERE closed IS NULL;

-- This function runs only after server authorization of the original signed
-- message, current registration, installation, branch and administrator.
CREATE FUNCTION public.pos_wholesale_till_v1(p_actor uuid,p_branch text,p_terminal uuid,p_installation uuid,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE
  task text:=p_request->>'task'; plan pos_wholesale.till_plans; enrolled jsonb;
  ref uuid:=(p_request->>'id')::uuid; result jsonb;
BEGIN
  IF p_request ? 'frozen' THEN
    IF (p_request#>>'{frozen,terminal}')::uuid IS DISTINCT FROM p_terminal
      OR (p_request#>>'{frozen,installation}')::uuid IS DISTINCT FROM p_installation
      OR jsonb_typeof(p_request->'frozen') IS DISTINCT FROM 'object'
      THEN RAISE EXCEPTION 'Unverified installation'; END IF;
    RETURN pos_wholesale.process(p_actor,p_branch,p_request->'command',p_request->'frozen');
  END IF;
  PERFORM 1 FROM public.app_users WHERE id=p_actor AND is_active AND (role::text='admin' OR role_slug='admin')
    AND (nullif(store_id,'') IS NULL OR store_id=p_branch) FOR SHARE;
  IF NOT FOUND OR p_installation IS NULL OR p_terminal IS NULL THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_branch,419));
  -- Bind each acknowledgement to the actual claim and approved installation.
  SELECT jsonb_object_agg(t.id::text,jsonb_build_object('installation',a->>'installation',
    'claim',encode(sha256(convert_to(jsonb_build_array(t.id,t.claimed_by_device,extract(epoch FROM t.claimed_at),
      extract(epoch FROM t.activated_at))::text,'utf8')),'hex'))) INTO enrolled
    FROM public.terminal_tokens t
    LEFT JOIN LATERAL (SELECT item FROM jsonb_array_elements(p_request->'fleet') item
      WHERE (item->>'id')::uuid=t.id AND item->>'version'=t.app_version AND t.last_seen_at>=t.claimed_at
        AND nullif(t.claimed_by_device,'') IS NOT NULL AND t.platform='pc') matched(a) ON true
    WHERE t.location_id=p_branch AND t.status IN ('active','used') AND t.revoked_at IS NULL AND t.replaced_by IS NULL;
  IF (enrolled->p_terminal::text->>'installation')::uuid IS DISTINCT FROM p_installation
     OR EXISTS(SELECT 1 FROM jsonb_each(enrolled) e WHERE e.value->>'installation' IS NULL)
     OR (SELECT count(*) FROM jsonb_each(enrolled))<>jsonb_array_length(p_request->'fleet')
    THEN RAISE EXCEPTION 'Verify every selling device before reserving stock'; END IF;
  IF task='list' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'items',items,'own',terminal=p_terminal AND actor=p_actor,
      'waiting',NOT (acknowledged ? p_terminal::text),'closed',closed IS NOT NULL,
      'stock',CASE WHEN closed IS NOT NULL THEN (SELECT jsonb_object_agg(p.id::text,(p.stock_by_store->>p_branch)::int)
        FROM public.products p JOIN jsonb_array_elements(items) i ON p.id=(i->>'productId')::uuid) END) ORDER BY id),'[]') INTO result
    FROM pos_wholesale.till_plans WHERE branch=p_branch AND cohort=enrolled AND
      ((closed IS NULL AND (NOT (acknowledged ? p_terminal::text) OR terminal=p_terminal AND actor=p_actor))
      OR (closed IS NOT NULL AND (p_request->'local') ? id::text));
    RETURN jsonb_build_object('result',result);
  END IF;
  IF ref IS NULL THEN RAISE EXCEPTION 'Missing allocation'; END IF;
  SELECT * INTO plan FROM pos_wholesale.till_plans WHERE id=ref FOR UPDATE;
  -- A cancelled intent may never have reached this server. Retain a closed
  -- identity so that a delayed retry cannot recreate the hold.
  IF NOT FOUND AND task='close' AND p_request->'accepted'='[]'::jsonb THEN
    INSERT INTO pos_wholesale.till_plans(id,branch,actor,terminal,installation,items,slots,cohort,closed)
      VALUES(ref,p_branch,p_actor,p_terminal,p_installation,'[]',1,enrolled,clock_timestamp());
    RETURN jsonb_build_object('result',jsonb_build_object('id',ref,'closed',true));
  END IF;
  IF plan.id IS NULL AND task='prepare' THEN
    IF jsonb_typeof(p_request->'items') IS DISTINCT FROM 'array' OR jsonb_array_length(p_request->'items') NOT BETWEEN 1 AND 100
       OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_request->'items') i WHERE coalesce(i->>'quantity','') !~ '^[1-9][0-9]{0,2}$')
       OR (SELECT count(DISTINCT (i->>'productId')::uuid) FROM jsonb_array_elements(p_request->'items') i)<>jsonb_array_length(p_request->'items')
       OR (SELECT sum((i->>'quantity')::int) FROM jsonb_array_elements(p_request->'items') i) IS DISTINCT FROM (p_request->>'count')::int
      THEN RAISE EXCEPTION 'Invalid reservation'; END IF;
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_request->'items') i LEFT JOIN public.products p ON p.id=(i->>'productId')::uuid
      WHERE p.id IS NULL OR p.is_archived OR p.deleted_at IS NOT NULL OR public.product_available_in_catalogue(p.id,p_branch) IS NOT TRUE
       OR pos_wholesale.available(p,p_branch)<(i->>'quantity')::int)
      THEN RAISE EXCEPTION 'Insufficient unreserved stock'; END IF;
    INSERT INTO pos_wholesale.till_plans(id,branch,actor,terminal,installation,items,slots,cohort)
      VALUES(ref,p_branch,p_actor,p_terminal,p_installation,p_request->'items',(p_request->>'count')::int,enrolled)
      RETURNING * INTO plan;
  END IF;
  IF plan.id IS NULL OR plan.branch<>p_branch OR plan.cohort<>enrolled THEN RAISE EXCEPTION 'Check the reservation fleet'; END IF;
  IF task='protect' AND plan.closed IS NULL AND plan.items=p_request->'items' THEN
    UPDATE pos_wholesale.till_plans SET acknowledged=acknowledged||jsonb_build_object(p_terminal::text,p_installation) WHERE id=ref;
    RETURN jsonb_build_object('result',jsonb_build_object('id',ref));
  END IF;
  IF plan.actor<>p_actor OR plan.terminal<>p_terminal OR plan.installation<>p_installation THEN RAISE EXCEPTION 'Reservation conflict'; END IF;
  IF task='close' THEN
    PERFORM 1 FROM pos_wholesale.till_grants WHERE id=ref FOR UPDATE;
    IF (SELECT coalesce(jsonb_agg(operation_id ORDER BY operation_id),'[]') FROM pos_wholesale.till_numbers
      WHERE grant_id=ref AND operation_id IS NOT NULL) IS DISTINCT FROM p_request->'accepted'
      THEN RAISE EXCEPTION 'Confirm every invoice before release'; END IF;
    IF plan.closed IS NULL THEN
      UPDATE pos_wholesale.till_units SET remaining=0 WHERE grant_id=ref;
      UPDATE pos_wholesale.till_grants SET closed=clock_timestamp() WHERE id=ref;
      UPDATE pos_wholesale.till_plans SET closed=clock_timestamp() WHERE id=ref;
    END IF;
    RETURN jsonb_build_object('result',jsonb_build_object('id',ref,'closed',true));
  END IF;
  IF plan.closed IS NOT NULL THEN RAISE EXCEPTION 'Reservation closed'; END IF;
  IF task='prepare' AND plan.items=p_request->'items' AND plan.slots=(p_request->>'count')::int THEN
    RETURN jsonb_build_object('result',jsonb_build_object('id',ref));
  ELSIF task='reserve' THEN
    IF EXISTS (SELECT 1 FROM jsonb_each(enrolled) x WHERE plan.acknowledged->>x.key IS DISTINCT FROM x.value->>'installation')
      THEN RETURN jsonb_build_object('result',jsonb_build_object('id',ref,'waiting',true)); END IF;
    RETURN jsonb_build_object('result',pos_wholesale.reserve(ref,p_actor,p_branch,p_terminal,p_installation,plan.items,plan.slots));
  END IF;
  RAISE EXCEPTION 'Unknown reservation task';
END $fn$;
REVOKE ALL ON FUNCTION public.pos_wholesale_till_v1(uuid,text,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pos_wholesale_till_v1(uuid,text,uuid,uuid,jsonb) TO service_role;
NOTIFY pgrst, 'reload schema';
