-- REVIEW DRAFT: Beta only. Function body only; same privileges, staff/feature/receipt/branch gates.
DO $guard$
BEGIN
 IF NOT EXISTS (
   SELECT 1 FROM pg_catalog.pg_proc p
   WHERE p.oid='private.catalogue_page_receipts(uuid[])'::regprocedure
     AND p.prosecdef AND p.provolatile='s'
     AND 'search_path=""'=ANY(p.proconfig)
     AND 'plan_cache_mode=force_custom_plan'=ANY(p.proconfig)
     AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(replace(p.prosrc,chr(13),''),'UTF8')),'hex')='99b47c601205e43a9feb092c900c6948efa308b16a7c2e9a9563494c571a0d1a'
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
  WITH candidates AS MATERIALIZED (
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
  ), visible_ids AS MATERIALIZED (
    SELECT public.readable_catalogue_product_ids() AS product_id
    WHERE EXISTS (SELECT 1 FROM candidates)
  ), destinations AS MATERIALIZED (
    SELECT c.* FROM candidates c
    WHERE c.product_id IN (SELECT v.product_id FROM visible_ids v)
  ), targets AS MATERIALIZED (
    SELECT s.id, nullif(btrim(s.group_id),'') AS cluster
    FROM public.stores s
    WHERE public.user_has_store_access(s.id)
  )
  SELECT d.product_id, array_agg(DISTINCT t.id ORDER BY t.id)
  FROM destinations d JOIN targets t ON t.id = d.id OR t.cluster = d.cluster
  GROUP BY d.product_id
$function$;
