-- Read-only web page projection. The migration runner owns the transaction.
-- Receipt evidence is intentionally private. Keep its existing staff, product,
-- cluster and target-store checks even on a direct call to this small helper.
-- Size the receipt plan for the current ID array. With a generic array
-- estimate PostgreSQL can rescan the receipt view for each product after
-- several pages. The setting is local to this function invocation only.
CREATE FUNCTION private.catalogue_page_receipts(p_ids uuid[])
RETURNS TABLE(product_id uuid, store_ids text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
SET plan_cache_mode = force_custom_plan
AS $function$
  WITH destinations AS MATERIALIZED (
    SELECT DISTINCT r.product_id, s.id, btrim(s.group_id) AS cluster
    FROM public.verified_purchase_catalogue_receipts r
    JOIN public.stores s ON s.id = r.store_id
    JOIN public.products p ON p.id = r.product_id AND p.deleted_at IS NULL
    WHERE cardinality(p_ids) BETWEEN 1 AND 500 AND r.product_id = ANY(p_ids)
      AND (SELECT public.is_staff_now())
      AND (SELECT public.has_perm('can_process_sale') OR public.has_perm('can_view_inventory')
        OR public.has_perm('can_add_new_product') OR public.has_perm('can_edit_product_details')
        OR public.has_perm('can_adjust_stock') OR public.has_perm('can_receive_purchase_order')
        OR public.has_perm('can_create_transfer') OR public.has_perm('can_receive_transfer')
        OR public.has_perm('can_approve_transfer') OR public.has_perm('can_view_sales_reports')
        OR public.has_perm('can_view_dashboard'))
      AND p.id IN (SELECT public.readable_catalogue_product_ids())
  ), targets AS MATERIALIZED (
    SELECT s.id, nullif(btrim(s.group_id),'') AS cluster
    FROM public.stores s
    WHERE public.user_has_store_access(s.id)
  )
  SELECT d.product_id, array_agg(DISTINCT t.id ORDER BY t.id)
  FROM destinations d JOIN targets t ON t.id = d.id OR t.cluster = d.cluster
  GROUP BY d.product_id
$function$;
REVOKE ALL ON FUNCTION private.catalogue_page_receipts(uuid[]) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION private.catalogue_page_receipts(uuid[]) TO authenticated;

-- The public reader runs as the signed-in caller. Product and both cost
-- relations retain their own RLS policies. Read each bounded page, its receipt
-- memberships and authorized cost periods in the same statement snapshot.
CREATE FUNCTION public.pos_catalogue_page(
  p_after uuid, p_through uuid, p_size integer, p_count boolean
) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
RETURN (
  WITH page AS MATERIALIZED (
    SELECT p.id, to_jsonb(p) AS item
    FROM public.products p
    WHERE (SELECT public.is_staff_now()) AND p.deleted_at IS NULL
      AND (p_after IS NULL OR p.id > p_after)
      AND (p_through IS NULL OR p.id <= p_through)
    ORDER BY p.id LIMIT least(500, greatest(0, coalesce(p_size,0)))
  ), receipts AS MATERIALIZED (
    SELECT * FROM private.catalogue_page_receipts(ARRAY(SELECT id FROM page))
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
  )
  SELECT jsonb_build_object(
    'count', CASE WHEN p_count AND p_after IS NULL AND p_through IS NULL THEN
      (SELECT count(*) FROM public.products p WHERE (SELECT public.is_staff_now()) AND p.deleted_at IS NULL)
    END,
    'rows', coalesce(jsonb_agg(page.item || jsonb_build_object(
       'verified_receiving_catalogue_store_ids', coalesce(r.store_ids, ARRAY[]::text[]),
       'initial_purchase_cost', nullif(coalesce(f.evidence,'{}'::jsonb) ||
                                       coalesce(w.evidence,'{}'::jsonb),'{}'::jsonb))
      ORDER BY page.id), '[]'::jsonb))
  FROM page
  LEFT JOIN receipts r ON r.product_id = page.id
  LEFT JOIN first_costs f ON f.product_id = page.id
  LEFT JOIN periods w ON w.product_id = page.id
);
REVOKE ALL ON FUNCTION public.pos_catalogue_page(uuid,uuid,integer,boolean) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.pos_catalogue_page(uuid,uuid,integer,boolean) TO authenticated;
NOTIFY pgrst, 'reload schema';
