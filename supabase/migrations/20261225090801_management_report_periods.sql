-- Private management views only. Existing undated settings remain in place.
-- The migration runner owns the transaction. No business data is copied or changed.
CREATE TABLE private.report_visibility_periods (
  branch text NOT NULL,
  product uuid NOT NULL,
  operation uuid NOT NULL REFERENCES private.report_visibility_changes(operation),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz,
  restored_by uuid REFERENCES private.report_visibility_changes(operation),
  superseded_by uuid REFERENCES private.report_visibility_changes(operation),
  PRIMARY KEY(branch,product,operation),
  CHECK (ends_at IS NULL OR starts_at <= ends_at)
);
ALTER TABLE private.report_visibility_periods ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.report_visibility_periods FROM PUBLIC, anon, authenticated, service_role;

-- Retain the existing invoker entry point, SKU allocator, scope checks and retry receipt.
CREATE OR REPLACE FUNCTION private.sales_report_visibility(req jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $body$
DECLARE
  who uuid := auth.uid();
  staff text := req->>'staff';
  mode text := req->>'scope';
  origin text := req->>'branch';
  shops text[];
  shop text;
  cluster_id text;
  op uuid;
  hide boolean;
  previous private.report_visibility_changes;
  entry jsonb;
  pid uuid;
  code text;
  amount text;
  current_hidden text[];
  label text;
  dated boolean := coalesce(req->>'version','')='2';
  editing boolean := mode<>'read' OR req->>'purpose'='manage';
  at_time timestamptz;
  start_time timestamptz;
  end_time timestamptz;
  legacy_op uuid;
  revisions jsonb;
  correct_op uuid;
BEGIN
  IF who IS NULL OR public.is_staff_now() IS NOT TRUE OR public.has_perm('can_view_sales_reports') IS NOT TRUE
    OR coalesce(mode,'') NOT IN ('read','branch','cluster')
    OR jsonb_typeof(req->'branches') IS DISTINCT FROM 'array'
    OR jsonb_array_length(req->'branches') NOT BETWEEN 1 AND 1000
  THEN RAISE EXCEPTION 'Report access denied.' USING ERRCODE='42501'; END IF;
  IF editing IS TRUE THEN
    IF public.has_perm('can_manage_report_visibility') IS NOT TRUE
       OR public.has_perm('can_bulk_edit_products') IS NOT TRUE OR public.has_perm('can_view_inventory') IS NOT TRUE
    THEN RAISE EXCEPTION 'Inventory access denied.' USING ERRCODE='42501'; END IF;
  ELSIF public.has_perm('can_view_filtered_sales') IS NOT TRUE THEN
    RAISE EXCEPTION 'Filtered report access denied.' USING ERRCODE='42501';
  END IF;
  SELECT array_agg(DISTINCT s ORDER BY s) INTO shops FROM jsonb_array_elements_text(req->'branches') s;
  IF cardinality(shops) <> jsonb_array_length(req->'branches') OR EXISTS (
    SELECT FROM unnest(shops) b WHERE public.user_has_store_access(b) IS NOT TRUE
      OR NOT EXISTS (SELECT FROM public.stores s WHERE s.id=b AND s.is_active AND s.deleted_at IS NULL)
      OR NOT EXISTS (SELECT FROM public.app_users a WHERE a.auth_user_id=who AND a.user_id=staff AND a.is_active
        AND (a.role::text='admin' OR a.role_slug='admin' OR
          (dated AND a.permissions->(CASE WHEN editing IS TRUE THEN 'can_manage_report_visibility'
            ELSE 'can_view_filtered_sales' END)='true'::jsonb)) AND (nullif(a.store_id,'') IS NULL OR a.store_id=b))
  ) THEN RAISE EXCEPTION 'Check report access to every location.' USING ERRCODE='42501'; END IF;

  IF mode='read' THEN
    IF NOT dated AND EXISTS(SELECT FROM private.report_visibility_periods WHERE branch=ANY(shops))
    THEN RAISE EXCEPTION 'Update the POS to view dated report filters.'; END IF;
    RETURN (SELECT jsonb_agg(jsonb_build_object('branch',b,'products',coalesce((
      SELECT jsonb_agg(h.product ORDER BY h.product) FROM private.report_hidden_products h WHERE h.branch=b
    ),'[]'::jsonb)) || CASE WHEN dated THEN jsonb_build_object('periods',coalesce((
      SELECT jsonb_agg(jsonb_build_object('product',p.product,'from',
        CASE WHEN isfinite(p.starts_at) THEN p.starts_at END,'until',p.ends_at,'operation',p.operation)
        ORDER BY p.product,p.starts_at)
      FROM private.report_visibility_periods p WHERE p.branch=b AND p.superseded_by IS NULL
        AND (p.ends_at IS NULL OR p.ends_at>p.starts_at)
    ),'[]'::jsonb),'asOf',statement_timestamp()) ELSE '{}'::jsonb END ORDER BY b) FROM unnest(shops) b);
  END IF;

  IF public.has_perm('can_bulk_edit_products') IS NOT TRUE OR public.has_perm('can_view_inventory') IS NOT TRUE
    OR origin IS NULL OR NOT (origin=ANY(shops)) OR (mode='branch' AND cardinality(shops)<>1)
  THEN RAISE EXCEPTION 'Inventory access denied.' USING ERRCODE='42501'; END IF;
  SELECT nullif(btrim(s.group_id),'') INTO cluster_id FROM public.stores s WHERE s.id=origin;
  IF mode='cluster' AND (cluster_id IS NULL OR cluster_id IS DISTINCT FROM req->>'cluster'
    OR shops IS DISTINCT FROM ARRAY(SELECT s.id FROM public.stores s WHERE s.is_active
       AND s.deleted_at IS NULL AND btrim(s.group_id)=cluster_id ORDER BY s.id))
  THEN RAISE EXCEPTION 'Cluster membership changed. Refresh Inventory and review the locations.'; END IF;

  op := (req->>'operation')::uuid;
  IF op IS NULL OR jsonb_typeof(req->'hidden') IS DISTINCT FROM 'boolean'
    OR jsonb_typeof(req->'items') IS DISTINCT FROM 'array'
    OR jsonb_array_length(req->'items') NOT BETWEEN 1 AND 100
    OR (SELECT count(DISTINCT (i->>'id')::uuid) FROM jsonb_array_elements(req->'items') i)
        <>jsonb_array_length(req->'items')
  THEN RAISE EXCEPTION 'Review up to 100 distinct products per batch.'; END IF;
  hide := (req->>'hidden')::boolean;
  IF EXISTS (SELECT FROM jsonb_array_elements(req->'items') i WHERE i ? 'price')
     AND (NOT hide OR public.has_perm('can_add_new_product') IS NOT TRUE
       OR public.has_perm('can_edit_product_price') IS NOT TRUE)
  THEN RAISE EXCEPTION 'New product access denied.' USING ERRCODE='42501'; END IF;
  IF req ? 'correct' THEN
    correct_op := (req->>'correct')::uuid;
    IF NOT hide OR correct_op IS NULL OR mode<>'branch' OR jsonb_array_length(req->'items')<>1
       OR (req->'items'->0) ? 'price' OR jsonb_typeof(req->'reason') IS DISTINCT FROM 'string'
       OR nullif(btrim(req->>'reason'),'') IS NULL OR req->>'from' IS NULL
       OR NOT EXISTS (SELECT FROM public.app_users a WHERE a.auth_user_id=who AND a.user_id=staff
          AND a.is_active AND (a.role::text='admin' OR a.role_slug='admin'))
    THEN RAISE EXCEPTION 'An administrator must review one location and give a reason.' USING ERRCODE='42501'; END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('visibility:'||op::text,0));
  SELECT * INTO previous FROM private.report_visibility_changes c WHERE c.operation=op;
  IF FOUND THEN
    IF previous.actor<>who OR previous.request<>req THEN RAISE EXCEPTION 'This operation belongs to another review.'; END IF;
    RETURN jsonb_build_object('operation',op,'count',jsonb_array_length(req->'items'));
  END IF;
  IF NOT dated THEN RAISE EXCEPTION 'Update the POS to save dated report filters.'; END IF;
  IF length(coalesce(req->>'reason',''))>240 OR (NOT hide AND (req->>'from' IS NOT NULL OR req->>'until' IS NOT NULL))
     OR EXISTS(SELECT FROM unnest(ARRAY[req->>'from',req->>'until']) t
       WHERE t IS NOT NULL AND t !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$')
  THEN RAISE EXCEPTION 'Review the dates and reason.'; END IF;
  INSERT INTO private.report_visibility_changes(operation,actor,request) VALUES(op,who,req);
  FOREACH shop IN ARRAY shops LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('report location:'||shop,0));
  END LOOP;

  at_time := date_trunc('milliseconds',clock_timestamp());
  start_time := coalesce((req->>'from')::timestamptz,at_time);
  end_time := (req->>'until')::timestamptz;
  IF end_time<=start_time THEN RAISE EXCEPTION 'End must be after start.'; END IF;

  FOR entry IN SELECT value FROM jsonb_array_elements(req->'items') ORDER BY (value->>'id')::uuid LOOP
    pid := (entry->>'id')::uuid;
    label := 'Row '||coalesce((entry->>'line')::int::text,'?')||' · ';
    code := entry->>'barcode';
    -- An expired period does not block a later period. Compare the exact
    -- open/scheduled operation, so a stale restore cannot close a new period.
    SELECT coalesce(array_agg(h.branch ORDER BY h.branch),ARRAY[]::text[]),
           coalesce(jsonb_object_agg(h.branch,h.operation),'{}'::jsonb)
      INTO current_hidden,revisions
      FROM (
        SELECT branch, NULL::uuid AS operation FROM private.report_hidden_products
          WHERE product=pid AND branch=ANY(shops)
        UNION ALL
        SELECT branch,operation FROM private.report_visibility_periods
          WHERE product=pid AND branch=ANY(shops) AND (ends_at IS NULL OR ends_at>at_time)
            AND restored_by IS NULL AND superseded_by IS NULL
      ) h;
    IF jsonb_typeof(entry->'before') IS DISTINCT FROM 'array'
       OR current_hidden IS DISTINCT FROM ARRAY(SELECT b FROM jsonb_array_elements_text(entry->'before') b ORDER BY b)
       OR (entry->'revisions') IS DISTINCT FROM revisions
    THEN RAISE EXCEPTION '%visibility changed. Review again.',label; END IF;
    IF entry ? 'price' THEN
      amount := entry->>'price';
      IF coalesce(code,'') !~ '^[A-Za-z0-9._/-]{1,80}$' OR length(btrim(coalesce(entry->>'name',''))) NOT BETWEEN 1 AND 120
        OR jsonb_typeof(entry->'name') IS DISTINCT FROM 'string' OR entry->>'name' ~ '[[:cntrl:]]'
        OR coalesce(amount,'') !~ '^[0-9]{1,8}([.][0-9]{1,2})?$' OR amount::numeric<=0
      THEN RAISE EXCEPTION '%check the barcode, product name and selling price.',label; END IF;
      IF EXISTS (SELECT FROM public.products p WHERE
        lower(btrim(p.barcode))=lower(code) OR lower(btrim(p.sku))=lower(code)
        OR (code ~ '^[0-9]+$' AND p.barcode ~ '^[0-9]+$' AND ltrim(p.barcode,'0')=ltrim(code,'0'))
        OR EXISTS (SELECT FROM unnest(p.barcode_aliases) a WHERE lower(btrim(a))=lower(code))
        OR EXISTS (SELECT FROM jsonb_array_elements(p.barcode_variants) v WHERE lower(btrim(v->>'code'))=lower(code)))
        OR EXISTS (SELECT FROM public.product_barcodes pb WHERE lower(btrim(pb.barcode))=lower(code))
      THEN RAISE EXCEPTION '%code unavailable. Check the barcode and leading zeros.',label; END IF;
      -- Normal product triggers allocate the global SKU and apply the zero-stock policy.
      INSERT INTO public.products(id,barcode,name,selling_price,stock_quantity,stock_by_store,owner_store_id)
        VALUES(pid,code,btrim(entry->>'name'),amount::numeric,0,'{}',origin);
    ELSE
      PERFORM 1 FROM public.products p WHERE p.id=pid AND p.deleted_at IS NULL
        AND p.barcode=code AND p.name=entry->>'name' FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION '%product changed. Refresh Inventory.',label; END IF;
    END IF;
    FOREACH shop IN ARRAY shops LOOP
      IF public.product_available_in_catalogue(pid,shop) IS NOT TRUE AND
         NOT EXISTS(SELECT FROM private.clearance_received_product_ids(ARRAY[shop]) i WHERE i=pid)
      THEN RAISE EXCEPTION '%product unavailable at a selected location.',label USING ERRCODE='42501'; END IF;
      IF hide THEN
        IF correct_op IS NOT NULL THEN
          UPDATE private.report_visibility_periods p SET superseded_by=op
          WHERE p.branch=shop AND p.product=pid AND p.operation=correct_op AND p.superseded_by IS NULL
            AND (p.ends_at IS NULL OR p.ends_at>p.starts_at)
            AND p.ends_at IS NOT DISTINCT FROM (req->>'previousEnd')::timestamptz;
          IF NOT FOUND OR (shop=ANY(current_hidden) AND (revisions->>shop)::uuid IS DISTINCT FROM correct_op
             AND (end_time IS NULL OR end_time>at_time))
          THEN RAISE EXCEPTION '%period changed or another filter is scheduled. Review again.',label; END IF;
        ELSIF shop=ANY(current_hidden) THEN CONTINUE;
        END IF;
        IF EXISTS (SELECT FROM private.report_visibility_periods p WHERE p.branch=shop AND p.product=pid
          AND p.superseded_by IS NULL
          AND tstzrange(p.starts_at,p.ends_at,'[)') && tstzrange(start_time,end_time,'[)'))
        THEN RAISE EXCEPTION '%overlaps an earlier filter period.',label; END IF;
        INSERT INTO private.report_visibility_periods(branch,product,operation,starts_at,ends_at)
          VALUES(shop,pid,op,start_time,end_time);
      ELSIF shop=ANY(current_hidden) THEN
        -- End an undated rule without losing its historical effect. Closing
        -- a future rule creates an empty interval and keeps its audit trail.
        DELETE FROM private.report_hidden_products h WHERE h.branch=shop AND h.product=pid
          RETURNING h.operation INTO legacy_op;
        IF FOUND THEN
          INSERT INTO private.report_visibility_periods(branch,product,operation,starts_at,ends_at,restored_by)
            VALUES(shop,pid,legacy_op,'-infinity',at_time,op);
        ELSE
          UPDATE private.report_visibility_periods p SET ends_at=greatest(at_time,p.starts_at), restored_by=op
          WHERE p.branch=shop AND p.product=pid AND p.operation=(revisions->>shop)::uuid;
          IF NOT FOUND THEN RAISE EXCEPTION '%visibility changed. Review again.',label; END IF;
        END IF;
      END IF;
    END LOOP;
  END LOOP;
  RETURN jsonb_build_object('operation',op,'count',jsonb_array_length(req->'items'));
END $body$;
NOTIFY pgrst,'reload schema';
