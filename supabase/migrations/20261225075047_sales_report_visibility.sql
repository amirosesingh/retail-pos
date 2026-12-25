-- Transaction owned by the migration runner. These are online report preferences.
-- Each selected location has independent rules. No replica or transaction filters.
CREATE TABLE private.report_visibility_changes (
  operation uuid PRIMARY KEY,
  actor uuid NOT NULL,
  request jsonb NOT NULL,
  committed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE private.report_hidden_products (
  branch text NOT NULL,
  product uuid NOT NULL,
  operation uuid NOT NULL REFERENCES private.report_visibility_changes(operation),
  PRIMARY KEY(branch,product)
);
ALTER TABLE private.report_visibility_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.report_hidden_products ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.report_visibility_changes, private.report_hidden_products
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.sales_report_visibility(req jsonb) RETURNS jsonb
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
BEGIN
  IF who IS NULL OR public.is_staff_now() IS NOT TRUE OR public.has_perm('can_view_sales_reports') IS NOT TRUE
    OR coalesce(mode,'') NOT IN ('read','branch','cluster')
    OR jsonb_typeof(req->'branches') IS DISTINCT FROM 'array'
    OR jsonb_array_length(req->'branches') NOT BETWEEN 1 AND 1000
  THEN RAISE EXCEPTION 'Report access denied.' USING ERRCODE='42501'; END IF;
  SELECT array_agg(DISTINCT s ORDER BY s) INTO shops FROM jsonb_array_elements_text(req->'branches') s;
  IF cardinality(shops) <> jsonb_array_length(req->'branches') OR EXISTS (
    SELECT FROM unnest(shops) b WHERE public.user_has_store_access(b) IS NOT TRUE
      OR NOT EXISTS (SELECT FROM public.stores s WHERE s.id=b AND s.is_active AND s.deleted_at IS NULL)
      OR NOT EXISTS (SELECT FROM public.app_users a WHERE a.auth_user_id=who AND a.user_id=staff AND a.is_active
        AND (a.role::text='admin' OR a.role_slug='admin') AND (nullif(a.store_id,'') IS NULL OR a.store_id=b))
  ) THEN RAISE EXCEPTION 'Check administrator access to every location.' USING ERRCODE='42501'; END IF;

  IF mode='read' THEN
    RETURN (SELECT jsonb_agg(jsonb_build_object('branch',b,'products',COALESCE((
      SELECT jsonb_agg(h.product ORDER BY h.product) FROM private.report_hidden_products h WHERE h.branch=b
    ),'[]'::jsonb))) FROM unnest(shops) b);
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

  PERFORM pg_advisory_xact_lock(hashtextextended('visibility:'||op::text,0));
  SELECT * INTO previous FROM private.report_visibility_changes c WHERE c.operation=op;
  IF FOUND THEN
    IF previous.actor<>who OR previous.request<>req THEN RAISE EXCEPTION 'This operation belongs to another review.'; END IF;
    RETURN jsonb_build_object('operation',op,'count',jsonb_array_length(req->'items'));
  END IF;
  INSERT INTO private.report_visibility_changes(operation,actor,request) VALUES(op,who,req);
  FOREACH shop IN ARRAY shops LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('report location:'||shop,0));
  END LOOP;

  FOR entry IN SELECT value FROM jsonb_array_elements(req->'items') ORDER BY (value->>'id')::uuid LOOP
    pid := (entry->>'id')::uuid;
    label := 'Row '||coalesce((entry->>'line')::int::text,'?')||' · ';
    code := entry->>'barcode';
    SELECT coalesce(array_agg(h.branch ORDER BY h.branch),ARRAY[]::text[]) INTO current_hidden
      FROM private.report_hidden_products h WHERE h.product=pid AND h.branch=ANY(shops);
    IF jsonb_typeof(entry->'before') IS DISTINCT FROM 'array'
       OR current_hidden IS DISTINCT FROM ARRAY(SELECT b FROM jsonb_array_elements_text(entry->'before') b ORDER BY b)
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
        INSERT INTO private.report_hidden_products(branch,product,operation) VALUES(shop,pid,op)
          ON CONFLICT(branch,product) DO NOTHING;
      ELSE
        DELETE FROM private.report_hidden_products h WHERE h.branch=shop AND h.product=pid;
      END IF;
    END LOOP;
  END LOOP;
  RETURN jsonb_build_object('operation',op,'count',jsonb_array_length(req->'items'));
END $body$;

CREATE FUNCTION public.sales_report_visibility(req jsonb) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path=pg_catalog
RETURN private.sales_report_visibility(req);
REVOKE ALL ON FUNCTION private.sales_report_visibility(jsonb),public.sales_report_visibility(jsonb)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.sales_report_visibility(jsonb),public.sales_report_visibility(jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
