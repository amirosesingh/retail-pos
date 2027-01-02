-- REVIEW DRAFT: restores the exact original helper; same grants.
DO $guard$
BEGIN
 IF NOT EXISTS (
   SELECT 1 FROM pg_catalog.pg_proc p
   WHERE p.oid='private.catalogue_page_receipts(uuid[])'::regprocedure
     AND p.prosecdef AND p.provolatile='s'
     AND 'search_path=""'=ANY(p.proconfig)
     AND 'plan_cache_mode=force_custom_plan'=ANY(p.proconfig)
     AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(replace(p.prosrc,chr(13),''),'UTF8')),'hex')='8ddd9125fbd3b6d47c92777eee936949d5a93a5d040d9cb28aea08ec3b65c971'
 ) THEN RAISE EXCEPTION 'Catalogue receipt helper changed; review before applying'; END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION private.catalogue_page_receipts(p_ids uuid[])
 RETURNS TABLE(product_id uuid, store_ids text[])
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_custom_plan'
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
