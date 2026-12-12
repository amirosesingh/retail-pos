-- A clearance campaign changes pricing policy only. Store the selected items together
-- in the existing branch/cluster configuration that synchronized tills already read.
CREATE OR REPLACE FUNCTION public.pos_save_clearance_campaign_v2(
  p_id uuid, p_previous jsonb, p_target jsonb, p_value jsonb, p_actor uuid
) RETURNS boolean LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
DECLARE
  mode text := coalesce(p_value->>'mode','fixed');
  bucket text := CASE mode WHEN 'up_to' THEN 'clearance_campaigns_up_to_v1' ELSE 'clearance_campaigns_v1' END;
  dest_scope text := p_target->>'scope';
  dest_id text := p_target->>'scopeId';
  prior public.settings_scoped%ROWTYPE;
  current_rule jsonb;
  branches text[];
  moved boolean;
BEGIN
  IF mode NOT IN ('fixed','up_to') THEN RAISE EXCEPTION 'Clearance: Invalid discount mode.'; END IF;
  -- Older fixed-only readers require the original strict JSON shape.
  p_value := p_value - 'mode';
  IF p_actor IS NULL OR p_id IS NULL OR dest_scope IS NULL OR dest_scope NOT IN ('BRANCH','CLUSTER')
    OR coalesce(dest_id,'')='' OR jsonb_typeof(p_value) IS DISTINCT FROM 'object'
    OR NOT (p_value ?& ARRAY['name','active','percent','productIds','startsAt','endsAt','revision'])
    OR jsonb_typeof(p_value->'active') IS DISTINCT FROM 'boolean' OR coalesce(trim(p_value->>'name'),'')=''
    OR jsonb_typeof(p_value->'percent') IS DISTINCT FROM 'number'
    OR ((p_value->>'percent')::numeric <= 0 OR (p_value->>'percent')::numeric > 100)
    OR (p_value->>'revision')::uuid IS NULL OR jsonb_typeof(p_value->'productIds') IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_value->'productIds') NOT BETWEEN 1 AND 1000
    OR (p_value->>'endsAt')::timestamptz <= (p_value->>'startsAt')::timestamptz
  THEN RAISE EXCEPTION 'Clearance: Invalid campaign settings.'; END IF;

  -- Serialize writes for one identity, including moves. A pair of scope locks in
  -- sorted order keeps opposing moves independent of their original direction.
  PERFORM pg_advisory_xact_lock(hashtextextended('clearance-id:'||p_id::text,0));
  PERFORM pg_advisory_xact_lock(hashtextextended(location,0)) FROM (
    SELECT DISTINCT lower(location) COLLATE "C" AS location FROM unnest(ARRAY['clearance-scope:'||dest_scope||':'||dest_id,
      'clearance-scope:'||(p_previous->>'scope')||':'||(p_previous->>'scopeId')]) location
    WHERE location IS NOT NULL ORDER BY 1
  ) locks;
  SELECT * INTO prior FROM public.settings_scoped WHERE key IN ('clearance_campaigns_v1','clearance_campaigns_up_to_v1') AND value ? p_id::text FOR UPDATE;
  current_rule := prior.value->p_id::text;
  moved := prior.key IS DISTINCT FROM bucket OR prior.scope IS DISTINCT FROM dest_scope OR prior.scope_id IS DISTINCT FROM dest_id;
  IF current_rule IS NOT NULL AND NOT moved AND current_rule=p_value THEN RETURN true; END IF;
  IF (current_rule IS NULL) <> (p_previous IS NULL)
    OR (current_rule IS NOT NULL AND (prior.scope IS DISTINCT FROM p_previous->>'scope'
      OR prior.scope_id IS DISTINCT FROM p_previous->>'scopeId'
      OR current_rule->>'revision' IS DISTINCT FROM p_previous->>'revision'
      OR current_rule->>'revision' = p_value->>'revision'))
  THEN RAISE EXCEPTION 'Clearance: Campaign changed. Reopen it before saving.'; END IF;
  IF (p_value->>'active')::boolean AND NOT EXISTS (
    SELECT 1 FROM public.public_flags WHERE key='clearance_pricing_modes_clients_ready' AND enabled
  ) THEN RAISE EXCEPTION 'Clearance: Confirm device compatibility in Marketing before activation.'; END IF;
  IF moved OR (p_value->>'active')::boolean OR current_rule->'productIds' IS DISTINCT FROM p_value->'productIds' THEN
    SELECT array_agg(s.id) INTO branches FROM public.stores s WHERE s.is_active AND s.archived_at IS NULL
      AND ((dest_scope='BRANCH' AND s.id=dest_id) OR (dest_scope='CLUSTER' AND s.group_id=dest_id AND
        EXISTS(SELECT 1 FROM public.store_groups g WHERE g.id=dest_id AND g.is_active AND g.archived_at IS NULL)));
    IF branches IS NULL THEN RAISE EXCEPTION 'Clearance: Select an active branch or cluster.'; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(p_value->'productIds') AS selected(id)
      WHERE (moved OR NOT coalesce(current_rule->'productIds' ? selected.id,false))
        AND NOT EXISTS (SELECT 1 FROM public.products p WHERE p.id=selected.id::uuid AND NOT p.is_archived AND p.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM unnest(branches) AS location(id) WHERE public.product_available_in_catalogue(p.id,location.id))))
    THEN RAISE EXCEPTION 'Clearance: A selected item is unavailable in this location.'; END IF;
  END IF;
  PERFORM set_config('pos.clearance_writer','campaign',true);
  IF moved AND current_rule IS NOT NULL THEN
    UPDATE public.settings_scoped SET value=value-p_id::text,updated_at=clock_timestamp(),updated_by=p_actor::text
      WHERE scope=prior.scope AND scope_id=prior.scope_id AND key=prior.key;
  END IF;
  INSERT INTO public.settings_scoped AS target(scope,scope_id,key,value,updated_by,updated_at)
    VALUES(dest_scope,dest_id,bucket,jsonb_build_object(p_id::text,p_value),p_actor::text,clock_timestamp())
    ON CONFLICT(scope,scope_id,key) DO UPDATE SET value=target.value || excluded.value,
      updated_at=excluded.updated_at,updated_by=excluded.updated_by;
  PERFORM set_config('pos.clearance_writer','',true);
  RETURN true;
END
$fn$;
REVOKE ALL ON FUNCTION public.pos_save_clearance_campaign_v2(uuid,jsonb,jsonb,jsonb,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pos_save_clearance_campaign_v2(uuid,jsonb,jsonb,jsonb,uuid) TO service_role;

-- Old applications may only edit the fixed campaigns they can read.
CREATE OR REPLACE FUNCTION public.pos_save_clearance_campaign_v1(
  p_id uuid, p_previous jsonb, p_target jsonb, p_value jsonb, p_actor uuid
) RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog AS $legacy$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('clearance-id:'||p_id::text,0));
  IF EXISTS (SELECT 1 FROM public.settings_scoped WHERE key='clearance_campaigns_up_to_v1' AND value ? p_id::text)
    THEN RAISE EXCEPTION 'Clearance: Update this device before changing the campaign.'; END IF;
  RETURN public.pos_save_clearance_campaign_v2(p_id,p_previous,p_target,p_value-'mode',p_actor);
END
$legacy$;
REVOKE ALL ON FUNCTION public.pos_save_clearance_campaign_v1(uuid,jsonb,jsonb,jsonb,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pos_save_clearance_campaign_v1(uuid,jsonb,jsonb,jsonb,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.guard_clearance_campaign_settings_v1() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $guard$
BEGIN
  IF ((TG_OP<>'INSERT' AND OLD.key IN ('clearance_campaigns_v1','clearance_campaigns_up_to_v1')) OR (TG_OP<>'DELETE' AND NEW.key IN ('clearance_campaigns_v1','clearance_campaigns_up_to_v1')))
     AND (current_user <> 'service_role' OR current_setting('pos.clearance_writer',true) IS DISTINCT FROM 'campaign')
  THEN RAISE EXCEPTION 'Clearance: Use the authorized campaign editor.'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$guard$;
REVOKE ALL ON FUNCTION public.guard_clearance_campaign_settings_v1() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS guard_clearance_campaign_settings_v1 ON public.settings_scoped;
CREATE TRIGGER guard_clearance_campaign_settings_v1 BEFORE INSERT OR UPDATE OR DELETE ON public.settings_scoped
FOR EACH ROW EXECUTE FUNCTION public.guard_clearance_campaign_settings_v1();

-- Clearance review applies only to receipts containing a scoped, active campaign.
-- The original shift and financial writers retain their definitions and privileges.
CREATE SCHEMA IF NOT EXISTS clearance_checkout_private;
REVOKE ALL ON SCHEMA clearance_checkout_private FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS clearance_checkout_private.receipts (
  sale_id uuid PRIMARY KEY, branch_id text NOT NULL, actor text NOT NULL, terminal text,
  request_hash bytea NOT NULL, writer_xid xid8 NOT NULL, result jsonb
);
ALTER TABLE clearance_checkout_private.receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON clearance_checkout_private.receipts FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION clearance_checkout_private.scope_id(id text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path=pg_catalog AS $id$
  SELECT CASE WHEN id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN lower(id) ELSE id END
$id$;

CREATE OR REPLACE FUNCTION clearance_checkout_private.campaigns(branch text, cluster text, skus text[], at_time timestamptz)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $campaigns$
  SELECT jsonb_agg(jsonb_build_object('key',bucket,'value',rules) ORDER BY bucket,scope,scope_id)
  FROM (
    SELECT s.key AS bucket,s.scope,s.scope_id,jsonb_object_agg(c.key,c.value) AS rules
    FROM public.settings_scoped s CROSS JOIN LATERAL jsonb_each(s.value) c
    WHERE s.key IN ('clearance_campaigns_v1','clearance_campaigns_up_to_v1')
      AND ((s.scope='BRANCH' AND clearance_checkout_private.scope_id(s.scope_id)=clearance_checkout_private.scope_id(branch))
        OR (s.scope='CLUSTER' AND clearance_checkout_private.scope_id(s.scope_id)=clearance_checkout_private.scope_id(cluster)))
      AND c.value->'active'='true'::jsonb
      AND coalesce(nullif(c.value->>'startsAt','')::timestamptz,'-infinity')<=at_time
      AND coalesce(nullif(c.value->>'endsAt','')::timestamptz,'infinity')>at_time
      AND EXISTS (SELECT FROM jsonb_array_elements_text(c.value->'productIds') p(id) WHERE lower(p.id)=ANY(skus))
    GROUP BY s.key,s.scope,s.scope_id
  ) matching
$campaigns$;
CREATE INDEX IF NOT EXISTS clearance_checkout_campaign_scope ON public.settings_scoped
  (key,scope,scope_id)
  WHERE key IN ('clearance_campaigns_v1','clearance_campaigns_up_to_v1');

CREATE INDEX IF NOT EXISTS clearance_checkout_product_price ON public.settings_scoped (lower(key))
  WHERE starts_with(key,'product_price:');

CREATE OR REPLACE FUNCTION clearance_checkout_private.lock_scopes(branch text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog AS $locks$
DECLARE cluster text; location text;
BEGIN
  SELECT group_id INTO cluster FROM public.stores WHERE clearance_checkout_private.scope_id(id)=clearance_checkout_private.scope_id(branch) FOR SHARE;
  FOR location IN SELECT lower(l) FROM unnest(ARRAY['clearance-scope:BRANCH:'||branch,'clearance-scope:CLUSTER:'||cluster]) l WHERE l IS NOT NULL ORDER BY lower(l) COLLATE "C" LOOP
    PERFORM pg_advisory_xact_lock_shared(hashtextextended(location,0));
  END LOOP;
  RETURN cluster;
END
$locks$;

CREATE OR REPLACE FUNCTION public.pos_clearance_sale_context_v1(p_branch text,p_terminal text,p_items jsonb,p_approver text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $context$
DECLARE
  skus text[]; ids uuid[]; cluster text; rules jsonb; settings jsonb; authority text; at_time timestamptz:=clock_timestamp();
BEGIN
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Review the items on this clearance bill.';
  END IF;
  SELECT array_agg(DISTINCT (i->>'product_id')::uuid) INTO ids FROM jsonb_array_elements(p_items) i;
  skus:=ids::text[];
  SELECT group_id INTO cluster FROM public.stores WHERE clearance_checkout_private.scope_id(id)=clearance_checkout_private.scope_id(p_branch);
  rules:=clearance_checkout_private.campaigns(p_branch,cluster,skus,at_time);
  IF rules IS NULL THEN RETURN NULL; END IF;
  SELECT jsonb_build_object('enable_tax',enable_tax,'tax_mode',tax_mode,'tax_percentage',tax_percentage,
    'time_zone',time_zone,'integration_settings',jsonb_build_object('rounding',integration_settings->'rounding'))
    INTO settings FROM public.pos_settings ORDER BY id LIMIT 1;
  IF p_approver IS NOT NULL THEN
    SELECT encode(sha256(convert_to(jsonb_build_array(
      (SELECT jsonb_agg(jsonb_build_array(u.id,u.user_id,u.is_active,u.store_id,u.role,u.role_slug,u.permissions) ORDER BY u.id)
       FROM public.app_users u WHERE lower(u.user_id)=lower(p_approver)),
      (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM public.authorization_actions a
       WHERE a.action_key='discount_over_limit' AND (a.scope_id='' OR a.scope_id=p_branch)),
      (SELECT jsonb_agg(jsonb_build_array(s.store_id,s.max_cashier_discount_percent) ORDER BY s.store_id)
       FROM public.pos_store_settings s WHERE s.store_id IN ('',p_branch)))::text,'UTF8')),'hex') INTO authority;
  END IF;
  RETURN jsonb_build_object('campaigns',rules,'cluster',cluster,'settings',coalesce(settings,'{}'),
    'settingFields',coalesce((SELECT jsonb_agg(jsonb_build_object('key',s.key,'value',CASE WHEN s.key='pos_field:integration_settings'
      THEN jsonb_build_object('rounding',s.value->'rounding') ELSE s.value END) ORDER BY s.key)
      FROM public.settings_scoped s WHERE s.scope='GLOBAL' AND s.scope_id='' AND s.key IN ('pos_field:enable_tax','pos_field:tax_mode','pos_field:tax_percentage','pos_field:integration_settings')),'[]'),
    'settingOverrides',coalesce((SELECT jsonb_agg(jsonb_build_object('scope',s.scope,'section',s.section,'patch',
      CASE WHEN s.section='tax' THEN jsonb_build_object('tax',s.patch->'tax') ELSE jsonb_build_object('integrations',jsonb_build_object('rounding',s.patch#>'{integrations,rounding}')) END)
      ORDER BY s.scope,s.section,s.scope_id) FROM public.settings_overrides s WHERE s.section IN ('tax','rounding') AND
      ((s.scope='BRANCH' AND clearance_checkout_private.scope_id(s.scope_id)=clearance_checkout_private.scope_id(p_branch))
       OR (s.scope='CLUSTER' AND clearance_checkout_private.scope_id(s.scope_id)=clearance_checkout_private.scope_id(nullif(cluster,''))))),'[]'),
    'settingLocks',coalesce((SELECT jsonb_agg(jsonb_build_object('section',l.section,'locked',l.locked) ORDER BY l.section)
      FROM public.settings_locks l WHERE l.section IN ('tax','rounding')),'[]'),
    'authority',authority,'day',to_char(at_time AT TIME ZONE coalesce(nullif(settings->>'time_zone',''),current_setting('TimeZone')),'YYYY-MM-DD'),
    'products',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'selling_price',selling_price,'barcode_variants',barcode_variants) ORDER BY id)
      FROM public.products WHERE id=ANY(ids)),'[]'),
    'prices',coalesce((SELECT jsonb_agg(jsonb_build_object('key',s.key,'scope',s.scope,'value',s.value) ORDER BY s.scope,s.scope_id,s.key)
      FROM public.settings_scoped s WHERE starts_with(s.key,'product_price:') AND lower(s.key)=ANY(ARRAY(SELECT 'product_price:'||id FROM unnest(skus) id))
        AND (s.scope='GLOBAL' OR (s.scope='BRANCH' AND clearance_checkout_private.scope_id(s.scope_id)=clearance_checkout_private.scope_id(p_branch))
          OR (s.scope='CLUSTER' AND clearance_checkout_private.scope_id(s.scope_id)=clearance_checkout_private.scope_id(coalesce(nullif(cluster,''),'default')))
          OR (s.scope='TERMINAL' AND clearance_checkout_private.scope_id(s.scope_id)=clearance_checkout_private.scope_id(p_terminal)))),'[]'),
    'promotions',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'promo_type',promo_type,'is_active',is_active,'start_date',start_date,
      'end_date',end_date,'foc_product_id',foc_product_id,'code_cluster_id',code_cluster_id,'discount_percent',discount_percent,'min_spend',min_spend) ORDER BY id)
      FROM public.promotions WHERE is_active AND deleted_at IS NULL AND (promo_type='foc' OR (promo_type='item_sale' AND foc_product_id=ANY(ids)))),'[]'));
END
$context$;
REVOKE ALL ON FUNCTION public.pos_clearance_sale_context_v1(text,text,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pos_clearance_sale_context_v1(text,text,jsonb,text) TO service_role;

-- Earlier ordinary sales have no clearance receipt. Confirm an unchanged
-- persisted graph read-only when a campaign was enabled after their first save.
CREATE OR REPLACE FUNCTION clearance_checkout_private.prior_sale(s jsonb,items jsonb,tenders jsonb,moves jsonb,member jsonb,exchange_bill text)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $prior$
DECLARE sale public.sales%ROWTYPE; sid uuid:=(s->>'id')::uuid;
BEGIN
  SELECT * INTO sale FROM public.sales WHERE id=sid FOR SHARE;
  IF NOT FOUND OR sale.client_transaction_id IS NULL OR sale.client_transaction_id IS DISTINCT FROM s->>'client_transaction_id'
    OR sale.bill_number IS DISTINCT FROM s->>'bill_number' OR sale.store_id IS DISTINCT FROM s->>'store_id'
    OR NOT (s ?& ARRAY['subtotal_amount','discount_amount','tax_amount','total_amount','paid_amount','payment_type'])
    OR jsonb_populate_record(sale,s) IS DISTINCT FROM sale
    OR (member IS NOT NULL AND (member->>'id')::uuid IS DISTINCT FROM sale.member_id)
    OR (exchange_bill IS NOT NULL AND NOT EXISTS(SELECT FROM public.sales x WHERE x.bill_number=exchange_bill AND x.store_id=sale.store_id AND x.exchanged_to_bill_number=sale.bill_number))
    OR jsonb_array_length(items)<>(SELECT count(*) FROM public.sale_items WHERE sale_id=sid)
    OR jsonb_array_length(tenders)<>(SELECT count(*) FROM public.payment_transactions WHERE sale_id=sid)
    OR jsonb_array_length(moves)<>(SELECT count(*) FROM public.item_activity_logs WHERE reference=sale.bill_number AND store_id=sale.store_id AND activity_type IN ('sale','return'))
    THEN RETURN NULL; END IF;
  IF EXISTS(SELECT FROM jsonb_array_elements(items) i LEFT JOIN public.sale_items l ON l.id=(i->>'id')::uuid AND l.sale_id=sid
    WHERE l.id IS NULL OR (i->>'sale_id')::uuid IS DISTINCT FROM sid OR NOT (i ?& ARRAY['product_id','quantity','unit_price'])
    OR jsonb_populate_record(l,i-'branch_id'-'created_at') IS DISTINCT FROM l)
    OR EXISTS(SELECT FROM jsonb_array_elements(tenders) t LEFT JOIN public.payment_transactions pt ON pt.id=(t->>'id')::uuid AND pt.sale_id=sid
      WHERE pt.id IS NULL OR NOT (t ?& ARRAY['amount','method']) OR jsonb_populate_record(pt,t) IS DISTINCT FROM pt)
    OR EXISTS(SELECT FROM jsonb_array_elements(moves) m LEFT JOIN public.item_activity_logs l ON l.id=(m->>'id')::uuid
      LEFT JOIN public.stock_delta_applied d ON d.movement_id=l.id
      WHERE l.id IS NULL OR l.reference IS DISTINCT FROM sale.bill_number OR l.store_id IS DISTINCT FROM sale.store_id OR d.movement_id IS NULL
        OR d.product_id IS DISTINCT FROM (m->>'product_id')::uuid OR d.store_id IS DISTINCT FROM sale.store_id OR d.delta IS DISTINCT FROM (m->>'quantity_delta')::integer
        OR jsonb_populate_record(l,m) IS DISTINCT FROM l)
    OR EXISTS(SELECT FROM (SELECT items AS rows UNION ALL SELECT tenders UNION ALL SELECT moves) groups
      WHERE jsonb_array_length(rows)<>(SELECT count(DISTINCT v->>'id') FROM jsonb_array_elements(rows) v)) THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('id',sid,'client_transaction_id',sale.client_transaction_id);
END
$prior$;

CREATE OR REPLACE FUNCTION public.pos_clearance_checkout_v1(p_actor text,p_terminal text,p_context jsonb,p_expires timestamptz,p_replay_only boolean,
  p_choices jsonb,_sale jsonb,_items jsonb,_payments jsonb,_movements jsonb,_member jsonb,_exchange_bill text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $checkout$
DECLARE
  sid uuid:=(_sale->>'id')::uuid; branch text:=_sale->>'store_id'; prior clearance_checkout_private.receipts%ROWTYPE;
  digest bytea; saved jsonb; approver text:=nullif(_sale->>'authorized_by',''); rid uuid:=nullif(_sale->>'authorization_request_id','')::uuid;
BEGIN
  IF sid IS NULL OR nullif(branch,'') IS NULL OR nullif(p_actor,'') IS NULL OR p_replay_only IS NULL THEN RAISE EXCEPTION 'A complete clearance receipt is required.'; END IF;
  PERFORM shift_sharing_private.authorize(branch,p_terminal,p_actor,'can_process_sale');
  digest:=sha256(convert_to(jsonb_build_array(p_actor,p_terminal,_sale,_items,_payments,_movements,_member,_exchange_bill,p_choices)::text,'UTF8'));
  PERFORM pg_advisory_xact_lock(hashtextextended('clearance-sale:'||sid::text,0));
  SELECT * INTO prior FROM clearance_checkout_private.receipts WHERE sale_id=sid;
  IF FOUND THEN
    IF prior.request_hash<>digest OR prior.result IS NULL THEN RAISE EXCEPTION 'The clearance receipt differs from the saved sale.'; END IF;
    RETURN prior.result;
  END IF;
  IF EXISTS(SELECT FROM public.sales WHERE id=sid) THEN
    saved:=clearance_checkout_private.prior_sale(_sale,_items,_payments,_movements,_member,_exchange_bill);
    IF saved IS NOT NULL AND p_choices='[]'::jsonb THEN RETURN saved; END IF;
    RAISE EXCEPTION 'The saved sale differs from this clearance receipt.';
  END IF;
  IF p_replay_only THEN RAISE EXCEPTION 'No matching clearance receipt.' USING ERRCODE='PCL01'; END IF;
  PERFORM clearance_checkout_private.lock_scopes(branch);
  IF p_context IS NULL OR p_context IS DISTINCT FROM public.pos_clearance_sale_context_v1(branch,p_terminal,_items,approver) THEN
    RAISE EXCEPTION 'The clearance campaign or price changed. Review the bill before charging.';
  END IF;
  -- Compare the ledger tenders and movements to the same checkout facts used
  -- by the register. A zero rounded balance legitimately has zero tenders.
  IF EXISTS (
    WITH expected AS (
      SELECT t->>'method' AS method,(t->>'amount')::numeric AS amount FROM jsonb_array_elements(
        CASE WHEN jsonb_array_length(coalesce(_sale->'payments','[]'))>0 THEN _sale->'payments'
        ELSE jsonb_build_array(jsonb_build_object('method',_sale->>'payment_type','amount',_sale->'paid_amount')) END) t
    ), actual AS (SELECT t->>'method' AS method,(t->>'amount')::numeric AS amount FROM jsonb_array_elements(_payments) t)
    (SELECT * FROM expected WHERE amount<>0 EXCEPT ALL SELECT * FROM actual) UNION ALL
    (SELECT * FROM actual EXCEPT ALL SELECT * FROM expected WHERE amount<>0)
  ) OR EXISTS (
    WITH expected AS (SELECT (i->>'product_id')::uuid AS sku,-(i->>'quantity')::integer AS qty FROM jsonb_array_elements(_items) i WHERE i->>'product_id' IS NOT NULL),
      actual AS (SELECT (m->>'product_id')::uuid AS sku,(m->>'quantity_delta')::integer AS qty FROM jsonb_array_elements(_movements) m)
    (SELECT * FROM expected EXCEPT ALL SELECT * FROM actual) UNION ALL (SELECT * FROM actual EXCEPT ALL SELECT * FROM expected)
  ) THEN RAISE EXCEPTION 'The clearance tenders or stock movements differ from the bill.'; END IF;
  IF p_expires IS NOT NULL THEN
    IF p_expires<=clock_timestamp() OR NOT EXISTS(SELECT FROM public.app_users WHERE user_id=approver AND is_active FOR SHARE) THEN
      RAISE EXCEPTION 'Manager approval expired or is unavailable.';
    END IF;
    IF rid IS NOT NULL AND NOT EXISTS(SELECT FROM public.authorization_requests WHERE id=rid AND store_id=branch AND status='approved'
      AND consumed_at IS NOT NULL AND requested_by=p_actor AND decided_by=approver FOR SHARE) THEN RAISE EXCEPTION 'Request current manager approval for this bill.'; END IF;
  END IF;
  INSERT INTO clearance_checkout_private.receipts(sale_id,branch_id,actor,terminal,request_hash,writer_xid)
    VALUES(sid,branch,p_actor,p_terminal,digest,pg_current_xact_id());
  saved:=public.pos_checkout_sale_for_terminal(p_terminal,p_actor,_sale,_items,_payments,_movements,_member,_exchange_bill);
  IF saved->>'id' IS DISTINCT FROM sid::text OR NOT EXISTS(SELECT FROM public.sales WHERE id=sid AND store_id=branch) THEN RAISE EXCEPTION 'The clearance sale was not confirmed.'; END IF;
  IF (SELECT count(*) FROM public.sale_items WHERE sale_id=sid)<>jsonb_array_length(_items)
    OR (SELECT count(*) FROM public.payment_transactions WHERE sale_id=sid)<>jsonb_array_length(_payments)
    OR jsonb_array_length(_movements)<>(SELECT count(DISTINCT (m->>'id')::uuid) FROM jsonb_array_elements(_movements) m)
    OR EXISTS(SELECT FROM jsonb_array_elements(_movements) m WHERE NOT EXISTS (
      SELECT FROM public.stock_delta_applied d JOIN public.item_activity_logs l ON l.id=d.movement_id
      WHERE d.movement_id=(m->>'id')::uuid AND d.product_id=(m->>'product_id')::uuid AND d.store_id=branch AND d.delta=(m->>'quantity_delta')::integer
        AND l.reference=_sale->>'bill_number' AND l.product_id=d.product_id AND l.store_id=d.store_id)) THEN
    RAISE EXCEPTION 'The clearance receipt, tenders or stock movement could not be confirmed.';
  END IF;
  IF p_context IS DISTINCT FROM public.pos_clearance_sale_context_v1(branch,p_terminal,_items,approver) OR p_expires<=clock_timestamp() THEN
    RAISE EXCEPTION 'The clearance price or approval changed before payment.';
  END IF;
  UPDATE clearance_checkout_private.receipts SET result=saved WHERE sale_id=sid;
  RETURN saved;
END
$checkout$;
REVOKE ALL ON FUNCTION public.pos_clearance_checkout_v1(text,text,jsonb,timestamptz,boolean,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pos_clearance_checkout_v1(text,text,jsonb,timestamptz,boolean,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,text) TO service_role;

-- Native uploads already have an authoritative local receipt. These service-only
-- RPCs perform their own registration, branch, replay and audit checks. They
-- project that receipt or an administrator's correction at its original price.
CREATE OR REPLACE FUNCTION clearance_checkout_private.projection() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $projection$
  SELECT current_setting('role',true)='service_role' AND coalesce(current_setting('request.path',true),'') IN
    ('/rpc/pos_sync_push_batch','/rpc/pos_sync_push_aggregate','/rpc/pos_sync_push_financial_business_aggregate',
     '/rpc/pos_sync_cash_checkout_attested_v1','/rpc/pos_sync_cash_checkout_v1','/rpc/pos_sync_refund_v1','/rpc/pos_sync_refund_attested_v1',
     '/rpc/pos_admin_correct_sale','/rpc/pos_live_financial_admin_correct_sale','/rpc/pos_admin_add_missed_bill','/rpc/pos_live_financial_admin_add_missed_bill')
$projection$;

CREATE OR REPLACE FUNCTION clearance_checkout_private.needs_review(sid uuid, skus uuid[]) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog AS $needed$
DECLARE origin xid8; branch text; cluster text;
BEGIN
  SELECT writer_xid INTO origin FROM clearance_checkout_private.receipts WHERE sale_id=sid;
  IF FOUND THEN RETURN origin<>pg_current_xact_id(); END IF;
  SELECT store_id INTO branch FROM public.sales WHERE id=sid;
  cluster:=clearance_checkout_private.lock_scopes(branch);
  RETURN clearance_checkout_private.campaigns(branch,cluster,skus::text[],clock_timestamp()) IS NOT NULL;
END
$needed$;

CREATE OR REPLACE FUNCTION clearance_checkout_private.guard_item() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $item$
BEGIN
  IF clearance_checkout_private.projection() THEN RETURN coalesce(NEW,OLD); END IF;
  IF TG_OP<>'INSERT' AND clearance_checkout_private.needs_review(OLD.sale_id,ARRAY[OLD.product_id]) THEN
    RAISE EXCEPTION 'CLEARANCE_REVIEW_REQUIRED' USING ERRCODE='42501';
  END IF;
  IF TG_OP<>'DELETE' AND clearance_checkout_private.needs_review(NEW.sale_id,ARRAY[NEW.product_id]) THEN
    -- The deferred booking check sees the settled booking and the complete
    -- receipt after the booking writer links them in its own transaction.
    IF TG_OP='INSERT' AND current_setting('request.path',true)='/rpc/booking_handover' THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'CLEARANCE_REVIEW_REQUIRED' USING ERRCODE='42501';
  END IF;
  RETURN coalesce(NEW,OLD);
END
$item$;
DROP TRIGGER IF EXISTS clearance_checkout_item ON public.sale_items;
CREATE TRIGGER clearance_checkout_item BEFORE INSERT OR DELETE OR UPDATE OF sale_id,product_id,variant_code,quantity,unit_price,
  discount_amount,discount_percent,coupon_code,coupon_discount,is_foc,promo_id,id,tax_rate,is_return ON public.sale_items
FOR EACH ROW EXECUTE FUNCTION clearance_checkout_private.guard_item();

CREATE OR REPLACE FUNCTION clearance_checkout_private.guard_receipt() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $receipt$
DECLARE skus uuid[];
BEGIN
  IF clearance_checkout_private.projection() OR (current_setting('role',true)='service_role' AND
    current_setting('request.path',true) IN ('/rpc/pos_admin_correct_tender','/rpc/pos_live_financial_admin_correct_tender','/rpc/pos_sync_request_tender_v1')) THEN
    RETURN coalesce(NEW,OLD);
  END IF;
  IF TG_TABLE_NAME='payment_transactions' THEN
    IF EXISTS(SELECT FROM clearance_checkout_private.receipts r WHERE r.writer_xid<>pg_current_xact_id() AND
      ((TG_OP<>'INSERT' AND OLD.kind='payment' AND r.sale_id=OLD.sale_id) OR
       (TG_OP<>'DELETE' AND NEW.kind='payment' AND r.sale_id=NEW.sale_id))) THEN
      RAISE EXCEPTION 'CLEARANCE_REVIEW_REQUIRED' USING ERRCODE='42501';
    END IF;
  ELSE
    SELECT array_agg(product_id) INTO skus FROM public.sale_items WHERE sale_id=OLD.id;
    IF clearance_checkout_private.needs_review(OLD.id,skus) OR (OLD.store_id IS DISTINCT FROM NEW.store_id AND
      clearance_checkout_private.campaigns(NEW.store_id,clearance_checkout_private.lock_scopes(NEW.store_id),skus::text[],clock_timestamp()) IS NOT NULL) THEN RAISE EXCEPTION 'CLEARANCE_REVIEW_REQUIRED' USING ERRCODE='42501'; END IF;
  END IF;
  RETURN coalesce(NEW,OLD);
END
$receipt$;
DROP TRIGGER IF EXISTS clearance_checkout_totals ON public.sales;
CREATE TRIGGER clearance_checkout_totals BEFORE UPDATE OF store_id,subtotal_amount,discount_amount,total_amount,tax_amount,
  rounding_adjustment,coupon_discount,coupon_code,authorized_by,authorization_request_id,bill_number,member_id,payment_type,payments,paid_amount,change_amount,authorized_at ON public.sales
FOR EACH ROW WHEN ((OLD.store_id,OLD.subtotal_amount,OLD.discount_amount,OLD.total_amount,OLD.tax_amount,OLD.rounding_adjustment,OLD.coupon_discount,OLD.coupon_code,OLD.authorized_by,OLD.authorization_request_id,OLD.bill_number,OLD.member_id,OLD.payment_type,OLD.payments,OLD.paid_amount,OLD.change_amount,OLD.authorized_at)
  IS DISTINCT FROM (NEW.store_id,NEW.subtotal_amount,NEW.discount_amount,NEW.total_amount,NEW.tax_amount,NEW.rounding_adjustment,NEW.coupon_discount,NEW.coupon_code,NEW.authorized_by,NEW.authorization_request_id,NEW.bill_number,NEW.member_id,NEW.payment_type,NEW.payments,NEW.paid_amount,NEW.change_amount,NEW.authorized_at))
EXECUTE FUNCTION clearance_checkout_private.guard_receipt();
DROP TRIGGER IF EXISTS clearance_checkout_tender ON public.payment_transactions;
CREATE TRIGGER clearance_checkout_tender BEFORE INSERT OR DELETE OR UPDATE OF id,sale_id,store_id,source_type,shift_id,terminal_id,
  member_id,booking_id,amount,method,kind,status,client_transaction_id ON public.payment_transactions FOR EACH ROW
EXECUTE FUNCTION clearance_checkout_private.guard_receipt();

CREATE OR REPLACE FUNCTION clearance_checkout_private.booking_lines() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $booking$
DECLARE booked jsonb; actual jsonb;
BEGIN
  IF NOT clearance_checkout_private.needs_review(NEW.sale_id,ARRAY[NEW.product_id]) THEN RETURN NULL; END IF;
  SELECT b.lines INTO STRICT booked FROM public.bookings b JOIN public.sales s ON s.store_id=b.store_id AND s.bill_number=b.sale_receipt_no
    WHERE s.id=NEW.sale_id AND b.status='collected' AND b.member_id IS NOT DISTINCT FROM s.member_id
      AND (b.subtotal,b.discount,b.tax,b.total)=(s.subtotal_amount,s.discount_amount,s.tax_amount,s.total_amount);
  SELECT jsonb_agg(line ORDER BY line) INTO booked FROM (
    SELECT jsonb_build_array(nullif(b->>'productId','')::uuid,coalesce(b->>'variantCode',''),(b->>'qty')::integer,(b->>'price')::numeric,
      CASE WHEN b->>'discountType'='percent' THEN coalesce((b->>'discount')::numeric,0) ELSE 0 END,
      CASE WHEN b->>'discountType'='percent' THEN 0 ELSE coalesce((b->>'discount')::numeric,0) END,
      coalesce((b->>'couponDiscount')::numeric,0),coalesce(b->>'couponCode','')) AS line FROM jsonb_array_elements(booked) b
  ) expected;
  SELECT jsonb_agg(line ORDER BY line) INTO actual FROM (
    SELECT jsonb_build_array(product_id,coalesce(variant_code,''),quantity,unit_price,discount_percent,discount_amount,coupon_discount,coalesce(coupon_code,'')) AS line
    FROM public.sale_items WHERE sale_id=NEW.sale_id
  ) posted;
  IF booked IS DISTINCT FROM actual THEN RAISE EXCEPTION 'The receipt must match the original clearance booking.'; END IF;
  RETURN NULL;
END
$booking$;
DROP TRIGGER IF EXISTS clearance_booking_terms ON public.sale_items;
CREATE CONSTRAINT TRIGGER clearance_booking_terms AFTER INSERT ON public.sale_items DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
WHEN (current_setting('request.path',true)='/rpc/booking_handover') EXECUTE FUNCTION clearance_checkout_private.booking_lines();
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA clearance_checkout_private FROM PUBLIC,anon,authenticated,service_role;
NOTIFY pgrst,'reload schema';
