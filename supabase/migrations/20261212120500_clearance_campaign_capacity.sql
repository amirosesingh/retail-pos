-- Preserve the current scoped writer, catalogue checks and activation gates.
-- The migration runner owns the transaction. No campaign or flag is updated.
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
    OR jsonb_array_length(p_value->'productIds') NOT BETWEEN 1 AND 5000
    OR (p_value->>'endsAt')::timestamptz <= (p_value->>'startsAt')::timestamptz
  THEN RAISE EXCEPTION 'Clearance: Invalid campaign settings.'; END IF;

  IF (SELECT count(DISTINCT lower(id)) FROM jsonb_array_elements_text(p_value->'productIds') s(id))
      <> jsonb_array_length(p_value->'productIds')
  THEN RAISE EXCEPTION 'Clearance: Select each item once.'; END IF;

  IF mode='item_limits' THEN
    IF jsonb_typeof(p_value->'itemLimits') IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'Clearance: Provide a discount for every item.';
    END IF;
    IF (SELECT count(*) FROM jsonb_each(p_value->'itemLimits')) <> jsonb_array_length(p_value->'productIds')
      OR EXISTS (SELECT FROM jsonb_array_elements_text(p_value->'productIds') s(id)
        WHERE NOT (p_value->'itemLimits' ? lower(s.id)))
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
  -- Existing clients parse paused rules too. Keep exact retries and an
  -- unchanged emergency pause available if compatibility is later withdrawn.
  IF jsonb_array_length(p_value->'productIds') > 1000
    AND NOT EXISTS (SELECT 1 FROM public.public_flags WHERE key='clearance_5000_clients_ready' AND enabled)
    AND NOT (current_rule IS NOT NULL AND NOT moved AND NOT (p_value->>'active')::boolean
      AND (current_rule - 'revision' - 'active') = (p_value - 'revision' - 'active'))
  THEN RAISE EXCEPTION 'Clearance: Verify all devices support 5,000 items before saving more than 1,000.'; END IF;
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
-- Final public-schema privilege hardening for the campaign writer.
REVOKE ALL ON FUNCTION public.pos_save_clearance_campaign_v3(uuid,jsonb,jsonb,jsonb,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pos_save_clearance_campaign_v3(uuid,jsonb,jsonb,jsonb,uuid) TO service_role;
NOTIFY pgrst,'reload schema';
