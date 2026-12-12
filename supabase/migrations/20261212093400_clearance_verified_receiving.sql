-- Reuse the same posted and accepted receiving evidence as Inventory.
-- The receipt view remains private. Only service-side clearance operations can
-- request this set of product IDs for the already validated target locations.
CREATE OR REPLACE FUNCTION private.clearance_received_product_ids(p_locations text[])
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $received$
  SELECT DISTINCT receipt.product_id
  FROM public.verified_purchase_catalogue_receipts receipt
  JOIN public.products p ON p.id=receipt.product_id AND p.deleted_at IS NULL
  JOIN public.stores destination ON destination.id=receipt.store_id
  JOIN public.stores target ON target.id=ANY(p_locations)
    AND target.is_active AND target.archived_at IS NULL AND target.deleted_at IS NULL
    AND (destination.id=target.id OR (NULLIF(btrim(target.group_id),'') IS NOT NULL
      AND btrim(destination.group_id)=btrim(target.group_id)))
$received$;

-- Match the importer's single-line labels. Trim around line breaks only,
-- preserving ordinary internal spaces and all punctuation in product names.
CREATE OR REPLACE FUNCTION private.clearance_item_name(p_name text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path = '' AS $label$
  SELECT lower(regexp_replace(btrim(p_name, U&'\0009\000A\000B\000C\000D\0020\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'),
    U&'[\0009\000A\000B\000C\000D\0020\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF]*[\000D\000A\0085\2028\2029][\0009\000A\000B\000C\000D\0020\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF]*', ' ', 'g'))
$label$;

CREATE OR REPLACE FUNCTION public.pos_save_clearance_campaign_v3(
  p_id uuid, p_previous jsonb, p_target jsonb, p_value jsonb, p_actor uuid
) RETURNS boolean LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
DECLARE
  mode text := coalesce(p_value->>'mode','fixed');
  bucket text := CASE mode WHEN 'item_limits' THEN 'clearance_campaigns_item_limits_v1' WHEN 'up_to' THEN 'clearance_campaigns_up_to_v1' ELSE 'clearance_campaigns_v1' END;
  dest_scope text := p_target->>'scope';
  dest_id text := p_target->>'scopeId';
  prior public.settings_scoped%ROWTYPE;
  current_rule jsonb;
  branches text[];
  moved boolean;
BEGIN
  IF mode NOT IN ('fixed','up_to','item_limits') THEN RAISE EXCEPTION 'Clearance: Invalid discount mode.'; END IF;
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

  IF mode='item_limits' THEN
    IF jsonb_typeof(p_value->'itemLimits') IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'Clearance: Provide a discount for every item.';
    END IF;
    IF (SELECT count(*) FROM jsonb_each(p_value->'itemLimits')) <> jsonb_array_length(p_value->'productIds')
      OR EXISTS (SELECT FROM jsonb_array_elements_text(p_value->'productIds') s(id)
        WHERE NOT (p_value->'itemLimits' ? lower(s.id)))
      OR (SELECT count(DISTINCT lower(id)) FROM jsonb_array_elements_text(p_value->'productIds') s(id)) <> jsonb_array_length(p_value->'productIds')
      OR EXISTS (SELECT FROM jsonb_each(p_value->'itemLimits') r
        WHERE CASE WHEN jsonb_typeof(r.value)='number' THEN r.value::numeric NOT BETWEEN 0.01 AND 100
          OR r.value::numeric <> round(r.value::numeric,2) ELSE true END)
    THEN RAISE EXCEPTION 'Clearance: Provide one valid discount per selected item.'; END IF;
    IF (p_value->>'active')::boolean AND NOT EXISTS (SELECT FROM public.public_flags
      WHERE key='clearance_item_limits_clients_ready' AND enabled)
    THEN RAISE EXCEPTION 'Clearance: Confirm all selling devices support per-item limits before activation.'; END IF;
  ELSIF p_value ? 'itemLimits' THEN RAISE EXCEPTION 'Clearance: Per-item limits require the matching mode.';
  END IF;

  -- Serialize writes for one identity, including moves. A pair of scope locks in
  -- sorted order keeps opposing moves independent of their original direction.
  PERFORM pg_advisory_xact_lock(hashtextextended('clearance-id:'||p_id::text,0));
  PERFORM pg_advisory_xact_lock(hashtextextended(location,0)) FROM (
    SELECT DISTINCT lower(location) COLLATE "C" AS location FROM unnest(ARRAY['clearance-scope:'||dest_scope||':'||dest_id,
      'clearance-scope:'||(p_previous->>'scope')||':'||(p_previous->>'scopeId')]) location
    WHERE location IS NOT NULL ORDER BY 1
  ) locks;
  SELECT * INTO prior FROM public.settings_scoped WHERE key IN ('clearance_campaigns_v1','clearance_campaigns_up_to_v1','clearance_campaigns_item_limits_v1') AND value ? p_id::text FOR UPDATE;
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
    SELECT array_agg(s.id) INTO branches FROM public.stores s WHERE s.is_active AND s.archived_at IS NULL AND s.deleted_at IS NULL
      AND ((dest_scope='BRANCH' AND s.id=dest_id) OR (dest_scope='CLUSTER' AND s.group_id=dest_id AND
        EXISTS(SELECT 1 FROM public.store_groups g WHERE g.id=dest_id AND g.is_active AND g.archived_at IS NULL)));
    IF branches IS NULL THEN RAISE EXCEPTION 'Clearance: Select an active branch or cluster.'; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(p_value->'productIds') AS selected(id)
      WHERE (moved OR NOT coalesce(current_rule->'productIds' ? selected.id,false))
        AND NOT EXISTS (SELECT 1 FROM public.products p WHERE p.id=selected.id::uuid AND p.deleted_at IS NULL
          AND (EXISTS (SELECT 1 FROM unnest(branches) AS location(id) WHERE public.product_available_in_catalogue(p.id,location.id))
            OR p.id IN (SELECT private.clearance_received_product_ids(branches)))))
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

-- Return one result per workbook row, including ambiguous and missing matches.
CREATE OR REPLACE FUNCTION public.pos_clearance_import_matches_v1(p_scope text,p_scope_id text,p_rows jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $lookup$
DECLARE locations text[]; result jsonb;
BEGIN
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 128
  THEN RAISE EXCEPTION 'Clearance: Invalid import batch.'; END IF;
  SELECT array_agg(s.id) INTO locations FROM public.stores s
  WHERE s.is_active AND s.archived_at IS NULL AND s.deleted_at IS NULL AND
    ((p_scope='BRANCH' AND s.id=p_scope_id) OR (p_scope='CLUSTER' AND s.group_id=p_scope_id AND
    EXISTS(SELECT FROM public.store_groups g WHERE g.id=p_scope_id AND g.is_active AND g.archived_at IS NULL)));
  IF locations IS NULL THEN RAISE EXCEPTION 'Clearance: Select an active branch or cluster.'; END IF;
  WITH requested AS MATERIALIZED (
    SELECT ord,lower(btrim(item->>'barcode')) AS barcode,lower(btrim(item->>'sku')) AS sku,
      private.clearance_item_name(item->>'name') AS name FROM jsonb_array_elements(p_rows) WITH ORDINALITY r(item,ord)
  ), codes AS MATERIALIZED (
    SELECT DISTINCT barcode FROM requested WHERE barcode IS NOT NULL
  ), hits AS (
    SELECT r.ord,p.id FROM public.products p JOIN requested r ON lower(btrim(p.barcode))=r.barcode
    UNION
    SELECT r.ord,p.id FROM public.products p CROSS JOIN LATERAL unnest(p.barcode_aliases) a(code)
      JOIN requested r ON lower(btrim(a.code))=r.barcode WHERE EXISTS(SELECT FROM codes)
    UNION
    SELECT r.ord,p.id FROM public.products p CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(p.barcode_variants)='array' THEN p.barcode_variants ELSE '[]'::jsonb END
    ) v(entry) JOIN requested r ON lower(btrim(v.entry->>'code'))=r.barcode WHERE EXISTS(SELECT FROM codes)
    UNION
    SELECT r.ord,p.id FROM public.products p JOIN requested r ON r.barcode IS NULL AND r.sku=lower(btrim(p.sku))
    UNION
    SELECT r.ord,p.id FROM public.products p JOIN requested r ON r.barcode IS NULL AND r.sku IS NULL AND r.name=private.clearance_item_name(p.name)
  ), scoped AS MATERIALIZED (
    SELECT h.ord,p.id,p.name, ((r.name IS NULL OR private.clearance_item_name(p.name)=r.name) AND
      (r.sku IS NULL OR lower(btrim(p.sku))=r.sku)) AS agrees
    FROM hits h JOIN public.products p ON p.id=h.id JOIN requested r ON r.ord=h.ord
    WHERE p.deleted_at IS NULL AND (EXISTS (
      SELECT FROM unnest(locations) l(id) WHERE public.product_available_in_catalogue(p.id,l.id))
      OR p.id IN (SELECT private.clearance_received_product_ids(locations)))
  ), matches AS (
    SELECT r.ord,count(p.id) AS candidates,count(p.id) FILTER(WHERE p.agrees) AS matches,
      min(p.id::text) FILTER(WHERE p.agrees) AS id,min(p.name) FILTER(WHERE p.agrees) AS name
    FROM requested r LEFT JOIN scoped p ON p.ord=r.ord GROUP BY r.ord
  )
  SELECT jsonb_agg(CASE WHEN matches=1 THEN jsonb_build_object('status','matched','id',id,'name',name)
    ELSE jsonb_build_object('status',CASE WHEN matches>1 THEN 'ambiguous' WHEN candidates>0 THEN 'mismatch' ELSE 'missing' END)
    END ORDER BY ord) INTO result FROM matches;
  RETURN result;
END
$lookup$;
-- Final public-schema privilege hardening for both clearance endpoints and their private helpers.
REVOKE ALL ON FUNCTION private.clearance_item_name(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.clearance_item_name(text) TO service_role;
REVOKE ALL ON FUNCTION private.clearance_received_product_ids(text[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.clearance_received_product_ids(text[]) TO service_role;
REVOKE ALL ON FUNCTION public.pos_save_clearance_campaign_v3(uuid,jsonb,jsonb,jsonb,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pos_save_clearance_campaign_v3(uuid,jsonb,jsonb,jsonb,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.pos_clearance_import_matches_v1(text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pos_clearance_import_matches_v1(text,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';
