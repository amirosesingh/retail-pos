-- REVIEW DRAFT: additive, read-only catalogue delta page. Existing RPC unchanged.
-- Call as the authenticated invoker: product and cost relations keep existing RLS.
-- Sign exactly the same full product projection as pos_catalogue_page. An input
-- signature is only a transport hint, never an authorization or mutation decision.
CREATE FUNCTION public.pos_catalogue_delta_page(
  p_after uuid, p_through uuid, p_size integer, p_count boolean, p_known jsonb
) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
RETURN (
  WITH page AS MATERIALIZED (
    SELECT p.id, to_jsonb(p) AS item
    FROM public.products p
    WHERE (SELECT public.is_staff_now()) AND p.deleted_at IS NULL
      AND (p_after IS NULL OR p.id > p_after)
      AND (p_through IS NULL OR p.id <= p_through)
    ORDER BY p.id LIMIT least(1000, greatest(0, coalesce(p_size,0)))
  ), receipt_batches AS MATERIALIZED (
    -- Preserve the reviewed helper's 500-ID maximum. Do not broaden its ACL.
    SELECT array_agg(b.id ORDER BY b.id) AS ids
    FROM (SELECT id, (row_number() OVER (ORDER BY id)-1)/500 AS batch FROM page) b
    GROUP BY b.batch
  ), receipts AS MATERIALIZED (
    SELECT r.product_id, r.store_ids
    FROM receipt_batches b CROSS JOIN LATERAL private.catalogue_page_receipts(b.ids) r
  ), first_costs AS MATERIALIZED (
    SELECT e.product_id, jsonb_build_object('cost', e.unit_cost,
      'from', e.started_at, 'until', e.recorded_at) AS evidence
    FROM private.product_first_costs e
    WHERE e.unit_cost IS NOT NULL AND e.product_id = ANY(ARRAY(SELECT id FROM page)::uuid[])
  ), periods AS MATERIALIZED (
    SELECT w.product_id, jsonb_build_object('periods',jsonb_agg(jsonb_build_object(
      'branch',w.branch,'from',w.starts,'until',w.ends,'cost',w.cost)
      ORDER BY w.revision DESC)) AS evidence
    FROM private.purchase_cost_periods w
    WHERE w.product_id = ANY(ARRAY(SELECT id FROM page)::uuid[])
    GROUP BY w.product_id
  ), projected AS MATERIALIZED (
    SELECT page.id, page.item || jsonb_build_object(
      'verified_receiving_catalogue_store_ids', coalesce(r.store_ids, ARRAY[]::text[]),
      'initial_purchase_cost', nullif(coalesce(f.evidence,'{}'::jsonb) ||
                                      coalesce(w.evidence,'{}'::jsonb),'{}'::jsonb)) AS item
    FROM page
    LEFT JOIN receipts r ON r.product_id = page.id
    LEFT JOIN first_costs f ON f.product_id = page.id
    LEFT JOIN periods w ON w.product_id = page.id
  ), signed AS MATERIALIZED (
    SELECT id, item, pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(item::text,'UTF8')),'hex') AS signature
    FROM projected
  ), hints AS MATERIALIZED (
    -- Expand the bounded input once rather than decompressing and searching
    -- the entire JSON object for each product row.
    SELECT h.key AS id, h.value AS signature
    FROM pg_catalog.jsonb_each_text(CASE WHEN pg_catalog.jsonb_typeof(p_known)='object'
      AND pg_catalog.octet_length(p_known::text)<=150000 THEN p_known ELSE '{}'::jsonb END) h
  )
  SELECT jsonb_build_object(
    'version',1,
    'count', CASE WHEN p_count AND p_after IS NULL AND p_through IS NULL THEN
      (SELECT count(*) FROM public.products p WHERE (SELECT public.is_staff_now()) AND p.deleted_at IS NULL)
    END,
    -- The one-element entry is a positive server confirmation of this
    -- request's exact hint, not an omitted row or an unverified cache hit.
    'entries', coalesce(jsonb_agg(CASE WHEN h.signature=s.signature
      THEN jsonb_build_array(s.id) ELSE jsonb_build_array(s.id,s.signature,s.item) END
      ORDER BY s.id), '[]'::jsonb))
  FROM signed s LEFT JOIN hints h ON h.id=s.id::text
);
REVOKE ALL ON FUNCTION public.pos_catalogue_delta_page(uuid,uuid,integer,boolean,jsonb) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.pos_catalogue_delta_page(uuid,uuid,integer,boolean,jsonb) TO authenticated;
NOTIFY pgrst, 'reload schema';
