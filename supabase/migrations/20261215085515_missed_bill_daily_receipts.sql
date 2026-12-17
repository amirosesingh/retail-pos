-- MB01 belongs to historical entry. Normal registers keep their own sequences.
-- Only an updated client can request a daily number. Exact older retries retain their receipts.
DO $guard$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid=to_regprocedure('public.pos_admin_add_missed_bill(jsonb,text,text)')
    AND NOT prosecdef AND md5(replace(prosrc,chr(13)||chr(10),chr(10)))='a3d3aaa09bfa8e1ec115d3ef5e10ed7a')
    OR NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid=to_regprocedure('public.pos_missed_bill_options_v2(text,timestamptz,timestamptz,numeric)')
    AND NOT prosecdef AND md5(replace(prosrc,chr(13)||chr(10),chr(10)))='3c0683a83a93c16c90693b38ffcdd189')
  THEN RAISE EXCEPTION 'Verify the original missed bill checkout before upgrading'; END IF;
END $guard$;

-- Return only permitted checkout labels. Never return account numbers or integration secrets.
CREATE OR REPLACE FUNCTION public.pos_missed_bill_options_v2(p_store text,
  p_start timestamptz DEFAULT NULL,p_end timestamptz DEFAULT NULL,p_amount numeric DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $options$
DECLARE
  cluster_id text; accounts jsonb; methods jsonb; machines jsonb; matches jsonb:='[]';
BEGIN
  IF current_user NOT IN ('service_role','postgres') THEN RAISE EXCEPTION 'Server access required' USING ERRCODE='42501'; END IF;
  SELECT group_id INTO cluster_id FROM public.stores WHERE id=p_store AND is_active AND deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Branch unavailable'; END IF;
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
  IF EXISTS(SELECT 1 FROM public.payment_types) THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('code',type_code,'name',name,
      'requiresReference',requires_reference OR type_code='bank_transfer') ORDER BY sort_order,name),'[]')
      INTO methods FROM public.payment_types WHERE is_active AND type_code IN ('cash','card','wallet','bank_transfer');
  ELSE
    -- Same built-in historical tenders as checkout on a verified, empty methods table.
    methods:='[{"code":"cash","name":"Cash","requiresReference":false},{"code":"card","name":"Card","requiresReference":false},{"code":"wallet","name":"Wallet","requiresReference":false},{"code":"bank_transfer","name":"Bank transfer","requiresReference":true}]';
  END IF;
  IF p_start IS NOT NULL OR p_end IS NOT NULL OR p_amount IS NOT NULL THEN
    IF p_start IS NULL OR p_end IS NULL OR p_amount IS NULL OR p_end<=p_start OR p_end>p_start+interval '26 hours' OR p_amount<=0
    THEN RAISE EXCEPTION 'Check the requested business day and amount'; END IF;
    SELECT coalesce(jsonb_agg(to_jsonb(s)),'[]') INTO matches FROM (
      SELECT created_at AS "time",payment_type AS method FROM public.sales
      WHERE store_id=p_store AND created_at>=p_start AND created_at<p_end AND total_amount=p_amount
      ORDER BY created_at DESC LIMIT 6) s;
  END IF;
  RETURN jsonb_build_object('version',2,'dailyNumbers',true,'storeId',p_store,'machines',machines,'methods',methods,'matches',matches);
END $options$;
REVOKE ALL ON FUNCTION public.pos_missed_bill_options_v2(text,timestamptz,timestamptz,numeric) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pos_missed_bill_options_v2(text,timestamptz,timestamptz,numeric) TO service_role;

CREATE OR REPLACE FUNCTION public.pos_admin_add_missed_bill(p_entry jsonb,p_actor_id text,p_terminal text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $fn$
DECLARE
  key uuid; target text; occurred timestamptz; original_shift uuid; original_ref text;
  actor public.app_users%ROWTYPE; cashier public.app_users%ROWTYPE; branch public.stores%ROWTYPE;
  prior public.missed_bill_entries%ROWTYPE; receipt text; request_value jsonb;
  item jsonb; tender jsonb; product public.products%ROWTYPE; position integer := 0;
  qty integer; price numeric; cost numeric; reduction numeric; line_tax numeric;
  subtotal numeric := 0; discount numeric := 0; tax numeric := 0; total numeric; received numeric := 0;
  payments jsonb := '[]'::jsonb; payment_method text; stock_mode text; prevent_negative boolean;
  checkout_v2 boolean := coalesce(p_entry->>'checkoutVersion' IN ('2','3'),false);
  business_zone text; bill_day text; prefix text; next_number bigint;
  options jsonb; configured jsonb; machine jsonb; detail jsonb; label text; slip text; cash_change numeric:=0;
  movement_id uuid; delta_map jsonb := '{}'::jsonb; saved public.sales%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role','postgres') THEN RAISE EXCEPTION 'Administrator server authorization required' USING ERRCODE='42501'; END IF;
  SELECT * INTO actor FROM public.app_users WHERE user_id=p_actor_id AND is_active FOR SHARE;
  IF NOT FOUND OR (actor.role::text<>'admin' AND COALESCE(actor.role_slug,'')<>'admin') THEN RAISE EXCEPTION 'Only an active administrator can add a missed bill' USING ERRCODE='42501'; END IF;
  key := (p_entry->>'clientKey')::uuid; target := btrim(p_entry->>'storeId'); occurred := (p_entry->>'occurredAt')::timestamptz;
  original_shift := NULLIF(p_entry->>'originalShiftId','')::uuid;
  original_ref := btrim(COALESCE(p_entry->>'originalReference','')); stock_mode := p_entry->>'stockHandling';
  IF key IS NULL OR NULLIF(target,'') IS NULL OR occurred IS NULL OR occurred>now()+interval '1 minute' THEN RAISE EXCEPTION 'A past sale date, branch and retry key are required'; END IF;
  IF length(original_ref)>128 OR length(btrim(COALESCE(p_entry->>'reason','')))<3 OR length(p_entry->>'reason')>500
    OR stock_mode NOT IN ('deduct','already_corrected') OR stock_mode IS NULL
    OR length(btrim(COALESCE(p_entry->>'stockReason','')))<3 OR length(p_entry->>'stockReason')>500 THEN RAISE EXCEPTION 'Enter the reason and required stock-handling choice'; END IF;
  IF NULLIF(actor.store_id,'') IS NOT NULL AND lower(actor.store_id)<>lower(target) THEN RAISE EXCEPTION 'Administrator account is assigned to another branch' USING ERRCODE='42501'; END IF;
  IF p_terminal IS NOT NULL THEN
    IF NOT EXISTS(SELECT 1 FROM public.terminal_tokens t WHERE t.id::text=p_terminal AND t.status IN ('active','used') AND t.revoked_at IS NULL
      AND (t.location_id IS NULL OR lower(t.location_id)=lower(target))) THEN RAISE EXCEPTION 'Terminal branch mismatch or inactive registration' USING ERRCODE='42501'; END IF;
  END IF;
  SELECT * INTO branch FROM public.stores WHERE id=target AND deleted_at IS NULL AND is_active FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Select an active branch'; END IF;
  request_value := jsonb_build_object('entry',p_entry,'actor',p_actor_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('missed-bill:'||key::text,0));
  SELECT * INTO prior FROM public.missed_bill_entries WHERE id=key;
  IF FOUND THEN
    IF prior.request_value IS DISTINCT FROM request_value THEN RAISE EXCEPTION 'This retry key belongs to a different historical entry'; END IF;
    SELECT * INTO saved FROM public.sales WHERE id=prior.sale_id;
    RETURN jsonb_build_object('saleId',saved.id,'receiptNo',saved.bill_number,'sale',to_jsonb(saved),'items',
      (SELECT COALESCE(jsonb_agg(to_jsonb(si) ORDER BY si.id),'[]'::jsonb) FROM public.sale_items si WHERE si.sale_id=saved.id));
  END IF;
  SELECT * INTO cashier FROM public.app_users WHERE user_id=p_entry->>'cashierId' AND is_active
    AND (NULLIF(store_id,'') IS NULL OR lower(store_id)=lower(target)) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Select an active cashier assigned to this branch or all branches'; END IF;
  IF checkout_v2 AND lower(btrim(cashier.email)) LIKE '%@pos.local' THEN RAISE EXCEPTION 'Select an original staff account'; END IF;
  IF original_shift IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.shifts WHERE id=original_shift AND store_id=target
    AND opened_at<=occurred AND (closed_at IS NULL OR closed_at>=occurred)) THEN RAISE EXCEPTION 'Original shift does not match the branch and sale time'; END IF;
  IF original_ref<>'' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('missed-reference:'||target||':'||lower(original_ref),0));
    IF EXISTS(SELECT 1 FROM public.sales WHERE store_id=target AND lower(bill_number)=lower(original_ref))
      OR EXISTS(SELECT 1 FROM public.missed_bill_entries WHERE store_id=target AND lower(original_reference)=lower(original_ref))
    THEN RAISE EXCEPTION 'A bill with this original reference is already recorded; review history before adding it'; END IF;
  END IF;
  IF jsonb_typeof(p_entry->'items') IS DISTINCT FROM 'array' OR jsonb_array_length(p_entry->'items') NOT BETWEEN 1 AND 500
    OR jsonb_typeof(p_entry->'payments') IS DISTINCT FROM 'array' OR jsonb_array_length(p_entry->'payments') NOT BETWEEN 1 AND 20 THEN RAISE EXCEPTION 'Add valid items and already-received payments'; END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(p_entry->'items'))<>(SELECT count(DISTINCT (value->>'productId')::uuid) FROM jsonb_array_elements(p_entry->'items')) THEN RAISE EXCEPTION 'Combine duplicate product lines'; END IF;
  -- Lock in product order for safe simultaneous stock adjustments.
  PERFORM 1 FROM public.products p JOIN jsonb_array_elements(p_entry->'items') x ON p.id=(x->>'productId')::uuid ORDER BY p.id FOR UPDATE OF p;
  SELECT COALESCE((SELECT prevent_negative_stock_sale FROM public.pos_store_settings WHERE store_id=target),
    (SELECT prevent_negative_stock_sale FROM public.pos_store_settings WHERE store_id=''),false) INTO prevent_negative;
  FOR item IN SELECT value FROM jsonb_array_elements(p_entry->'items') LOOP
    IF EXISTS(SELECT 1 FROM (VALUES ('quantity'),('unitPrice'),('unitCost'),('discountAmount'),('taxAmount')) f(name)
      WHERE jsonb_typeof(item->f.name) IS DISTINCT FROM 'number' OR (item->>f.name)!~'^[0-9]+([.][0-9]+)?$') THEN RAISE EXCEPTION 'Item quantities and amounts must be finite nonnegative numbers'; END IF;
    qty := (item->>'quantity')::integer; price := (item->>'unitPrice')::numeric; cost := (item->>'unitCost')::numeric;
    reduction := (item->>'discountAmount')::numeric; line_tax := (item->>'taxAmount')::numeric;
    IF qty NOT BETWEEN 1 AND 100000 OR qty::numeric<>(item->>'quantity')::numeric OR price>100000000 OR cost>100000000
      OR reduction>price*qty OR reduction>100000000 OR line_tax>100000000
      OR price<>round(price,2) OR cost<>round(cost,2) OR reduction<>round(reduction,2) OR line_tax<>round(line_tax,2)
      OR (price*qty-reduction=0 AND line_tax>0)
      THEN RAISE EXCEPTION 'Check historical quantities, prices, discount and tax'; END IF;
    SELECT * INTO product FROM public.products WHERE id=(item->>'productId')::uuid AND deleted_at IS NULL;
    IF NOT FOUND OR NOT public.product_available_in_catalogue(product.id,target) THEN RAISE EXCEPTION 'Product is not in this branch cluster catalogue'; END IF;
    IF stock_mode='deduct' AND prevent_negative AND COALESCE((product.stock_by_store->>target)::numeric,0)<qty THEN RAISE EXCEPTION 'Insufficient branch stock; negative stock prevention is enabled'; END IF;
    subtotal := subtotal+price*qty; discount := discount+reduction; tax := tax+line_tax;
  END LOOP;
  total := round(subtotal-discount+tax,2);
  IF total<=0 OR total>100000000 THEN RAISE EXCEPTION 'Historical bill total must be positive and within the supported limit'; END IF;
  -- Exact replays above must not depend on later changes to payment accounts.
  IF checkout_v2 THEN
    options:=public.pos_missed_bill_options_v2(target);
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_entry->'payments') GROUP BY value->>'method' HAVING count(*)>1)
      THEN RAISE EXCEPTION 'Combine duplicate payment methods'; END IF;
  END IF;
  FOR tender IN SELECT value FROM jsonb_array_elements(p_entry->'payments') LOOP
    IF tender->>'method' NOT IN ('cash','card','bank_transfer','wallet') OR tender->>'method' IS NULL OR jsonb_typeof(tender->'amount') IS DISTINCT FROM 'number'
      OR tender->>'amount'!~'^[0-9]+([.][0-9]+)?$' OR (tender->>'amount')::numeric<=0 OR (tender->>'amount')::numeric>100000000
      OR (tender->>'amount')::numeric<>round((tender->>'amount')::numeric,2) THEN RAISE EXCEPTION 'Enter valid already-received payments'; END IF;
    received := received+(tender->>'amount')::numeric;
    detail := jsonb_build_object('method',tender->>'method','amount',(tender->>'amount')::numeric);
    IF checkout_v2 THEN
      SELECT value INTO configured FROM jsonb_array_elements(options->'methods') WHERE value->>'code'=tender->>'method';
      IF NOT FOUND THEN RAISE EXCEPTION 'This payment method is unavailable. Reload payment settings.'; END IF;
      slip:=btrim(coalesce(tender->>'reference',''));
      IF length(slip)>128 OR (configured->'requiresReference'='true'::jsonb AND slip='') THEN
        RAISE EXCEPTION 'Check the original payment reference'; END IF;
      IF slip<>'' THEN detail:=detail||jsonb_build_object('reference',slip,'ref',slip); END IF;
      IF tender->>'method'='card' THEN
        SELECT value INTO machine FROM jsonb_array_elements(options->'machines') WHERE value->>'id'=tender->>'accountId';
        IF NOT FOUND THEN RAISE EXCEPTION 'Select an active card machine for this branch'; END IF;
        label:=concat_ws(' · ',machine->>'name',nullif(machine->>'bankName',''));
        IF label IS DISTINCT FROM tender->>'bankName' THEN RAISE EXCEPTION 'Card machine details changed. Reload payment settings.'; END IF;
        detail:=detail||jsonb_build_object('accountId',machine->>'id','bankName',label);
        IF jsonb_array_length(machine->'acceptedCards')>0 THEN
          IF coalesce(tender->>'cardType','')='' OR NOT ((machine->'acceptedCards') ? (tender->>'cardType')) THEN
            RAISE EXCEPTION 'Choose a card type configured for this machine'; END IF;
          detail:=detail||jsonb_build_object('referenceNote',tender->>'cardType');
        ELSIF tender ? 'cardType' THEN RAISE EXCEPTION 'This machine has no configured card types'; END IF;
      ELSIF tender->>'method'='cash' THEN
        IF jsonb_typeof(tender->'cashTendered') IS DISTINCT FROM 'number'
           OR (tender->>'cashTendered')::numeric NOT BETWEEN (tender->>'amount')::numeric AND 100000000
           OR (tender->>'cashTendered')::numeric<>round((tender->>'cashTendered')::numeric,2)
        THEN RAISE EXCEPTION 'Check cash handed over'; END IF;
        cash_change:=(tender->>'cashTendered')::numeric-(tender->>'amount')::numeric;
      END IF;
    END IF;
    payments:=payments||jsonb_build_array(detail);
  END LOOP;
  IF round(received,2)<>total THEN RAISE EXCEPTION 'Already-received payments must equal the historical bill total'; END IF;
  payment_method := CASE WHEN jsonb_array_length(payments)=1 THEN payments->0->>'method' ELSE 'split' END;
  IF p_entry->>'checkoutVersion'='3' THEN
    -- Region settings follow the same branch / cluster / global order as the application.
    SELECT coalesce(
      (SELECT value->>'timeZone' FROM public.settings_scoped sc WHERE scope='GLOBAL' AND scope_id='' AND sc.key='pos_field:integration_settings'),
      (SELECT integration_settings->>'timeZone' FROM public.pos_settings WHERE id=1),
      (SELECT time_zone FROM public.pos_settings WHERE id=1)
    ) INTO business_zone;
    IF NOT EXISTS(SELECT 1 FROM public.settings_locks WHERE section='region' AND locked) THEN
      SELECT coalesce((SELECT patch#>>'{integrations,timeZone}' FROM public.settings_overrides
        WHERE section='region' AND patch#>>'{integrations,timeZone}' IS NOT NULL
          AND ((scope='BRANCH' AND scope_id=target) OR (scope='CLUSTER' AND scope_id=nullif(branch.group_id,'')))
        ORDER BY CASE WHEN scope='BRANCH' THEN 0 ELSE 1 END LIMIT 1),business_zone) INTO business_zone;
    END IF;
    -- An empty setting means the POS uses the device's resolved IANA zone.
    business_zone:=coalesce(nullif(business_zone,''),p_entry->>'receiptZone');
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_timezone_names WHERE name=business_zone) THEN
      RAISE EXCEPTION 'Check the original sale time zone before recording the bill';
    END IF;
    bill_day:=to_char(occurred AT TIME ZONE business_zone,'YYYYMMDD');
    IF bill_day IS DISTINCT FROM p_entry->>'receiptDay' THEN
      RAISE EXCEPTION 'Original day differs from the branch clock. Reload the branch and check the sale time';
    END IF;
    prefix:=regexp_replace(upper(coalesce(branch.code,'')),'[^A-Z0-9]','','g');
    IF prefix='' THEN RAISE EXCEPTION 'Set a branch code before issuing a missed receipt'; END IF;
    prefix:=prefix||'-MB01-'||bill_day||'-';
    -- Serialize by printed prefix, including branches whose normalized codes coincide.
    -- Replays have already returned above. Rolled-back writes consume no numbers.
    PERFORM pg_advisory_xact_lock(hashtextextended('missed-number:'||prefix,0));
    SELECT coalesce(max(substring(bill_number from length(prefix)+1)::bigint),0)+1 INTO next_number
      FROM public.sales WHERE bill_number LIKE prefix||'%'
        AND substring(bill_number from length(prefix)+1) ~ '^[0-9]{4,15}$';
    IF next_number>999999999999999 THEN RAISE EXCEPTION 'Missed receipt number limit reached'; END IF;
    receipt:=prefix||lpad(next_number::text,greatest(4,length(next_number::text)),'0');
  ELSE
    receipt := 'MB-'||key::text;
  END IF;
  INSERT INTO public.sales(id,bill_number,store_id,cashier_id,cashier_name,subtotal_amount,discount_amount,tax_amount,total_amount,
    paid_amount,change_amount,payment_type,payments,created_at,shift_id,client_transaction_id,created_by,updated_by,store_name_snapshot,store_address_snapshot)
    VALUES(key,receipt,target,cashier.user_id,cashier.full_name,subtotal,discount,tax,total,total+cash_change,cash_change,payment_method,payments,occurred,NULL,
      'missed:'||key::text,p_actor_id,p_actor_id,branch.name,branch.address) RETURNING * INTO saved;
  FOR item IN SELECT value FROM jsonb_array_elements(p_entry->'items') LOOP
    position := position+1; qty := (item->>'quantity')::integer; price := (item->>'unitPrice')::numeric;
    reduction := (item->>'discountAmount')::numeric; line_tax := (item->>'taxAmount')::numeric;
    SELECT * INTO product FROM public.products WHERE id=(item->>'productId')::uuid;
    INSERT INTO public.sale_items(id,sale_id,branch_id,product_id,product_name,unit_price,unit_cost,quantity,discount_amount,tax_rate,created_at)
      VALUES(md5(key::text||':item:'||position)::uuid,key,target,product.id,product.name,price,(item->>'unitCost')::numeric,qty,reduction/qty,
        CASE WHEN price*qty-reduction>0 THEN line_tax/(price*qty-reduction) ELSE 0 END,occurred);
    IF stock_mode='deduct' THEN
      movement_id := md5(key::text||':stock:'||product.id::text)::uuid;
      PERFORM public.stock_apply_delta(movement_id,product.id,target,-qty);
      INSERT INTO public.item_activity_logs(id,product_id,store_id,activity_type,reference,quantity_delta,staff_name,note)
        VALUES(movement_id,product.id,target,'adjustment',receipt,-qty,actor.full_name,'Historical missed bill: '||(p_entry->>'stockReason'));
      delta_map := delta_map||jsonb_build_object(product.id::text,-qty);
    END IF;
  END LOOP;
  position := 0;
  FOR tender IN SELECT value FROM jsonb_array_elements(payments) LOOP
    position := position+1;
    INSERT INTO public.payment_transactions(id,source_type,sale_id,store_id,shift_id,terminal_id,amount,method,kind,reference,
      cashier_id,cashier_name,note,paid_at,created_at,status,client_transaction_id,metadata)
      VALUES(md5(key::text||':payment:'||position)::uuid,'sale',key,target,NULL,p_terminal,(tender->>'amount')::numeric,tender->>'method','payment',coalesce(tender->>'reference',original_ref),
        cashier.user_id,cashier.full_name,'Historical payment already received; no drawer collection',occurred,occurred,'completed','missed:'||key::text||':'||position,
        jsonb_build_object('historicalEntry',true,'originalShiftId',original_shift,'enteredAt',now()) ||
          CASE WHEN checkout_v2 THEN jsonb_strip_nulls(jsonb_build_object('enteredBy',p_actor_id,
            'bank',tender->>'bankName','reference_note',tender->>'referenceNote',
            'voucher_reference',tender->>'reference','accountId',tender->>'accountId','cardType',tender->>'referenceNote',
            'cashTendered',CASE WHEN tender->>'method'='cash' THEN (tender->>'amount')::numeric+cash_change END,
            'changeGiven',CASE WHEN tender->>'method'='cash' THEN cash_change END)) ELSE '{}'::jsonb END);
  END LOOP;
  INSERT INTO public.missed_bill_entries(id,sale_id,store_id,original_reference,occurred_at,original_cashier_id,original_shift_id,
    stock_handling,stock_reason,reason,actor_id,terminal_id,request_value)
    VALUES(key,key,target,original_ref,occurred,cashier.user_id,original_shift,stock_mode,p_entry->>'stockReason',p_entry->>'reason',p_actor_id,p_terminal,request_value);
  INSERT INTO public.record_edits(id,record_type,record_id,reference,store_id,terminal_id,action_key,edited_by,edited_by_name,
    authorized_by,authorized_by_name,mode_used,before_value,after_value,stock_deltas,note)
    VALUES(key,'sale',key::text,receipt,target,p_terminal,'MISSED_BILL_ADDED',p_actor_id,actor.full_name,p_actor_id,actor.full_name,'admin','{}'::jsonb,
      jsonb_build_object('sale',to_jsonb(saved),'historicalEntry',p_entry,'enteredAt',now()),delta_map,p_entry->>'reason');
  RETURN jsonb_build_object('saleId',saved.id,'receiptNo',saved.bill_number,'sale',to_jsonb(saved),'items',
    (SELECT COALESCE(jsonb_agg(to_jsonb(si) ORDER BY si.id),'[]'::jsonb) FROM public.sale_items si WHERE si.sale_id=saved.id));
END $fn$;
REVOKE ALL ON FUNCTION public.pos_admin_add_missed_bill(jsonb,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pos_admin_add_missed_bill(jsonb,text,text) TO service_role;
NOTIFY pgrst,'reload schema';
