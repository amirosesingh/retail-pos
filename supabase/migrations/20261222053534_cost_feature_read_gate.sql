-- Mirror 20261022051000's restrictive product-read gate wherever it is installed.
-- Keep the helper's existing privileges and preserve deployments without that policy.
DO $gate$
BEGIN
 IF EXISTS (SELECT FROM pg_catalog.pg_policies WHERE schemaname='public' AND tablename='products'
            AND policyname='staff_feature_read' AND permissive='RESTRICTIVE' AND cmd IN ('SELECT','ALL')) THEN
CREATE OR REPLACE FUNCTION private.cost_catalogue_access(p_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $function$
 SELECT EXISTS (
   SELECT 1 FROM public.products p
   WHERE p.id=p_id AND p.deleted_at IS NULL
     AND (SELECT public.is_staff_now())
     AND (SELECT public.has_perm('can_view_cost_margin'))
     AND (SELECT public.has_perm('can_process_sale') OR public.has_perm('can_view_inventory')
       OR public.has_perm('can_add_new_product') OR public.has_perm('can_edit_product_details')
       OR public.has_perm('can_adjust_stock') OR public.has_perm('can_receive_purchase_order')
       OR public.has_perm('can_create_transfer') OR public.has_perm('can_receive_transfer')
       OR public.has_perm('can_approve_transfer') OR public.has_perm('can_view_sales_reports')
       OR public.has_perm('can_view_dashboard'))
     AND (
       EXISTS (SELECT 1 FROM public.stores s
         WHERE public.user_has_store_access(s.id)
           AND public.product_available_in_catalogue(p.id,s.id))
       OR cardinality(public.verified_receiving_catalogue_store_ids(p))>0
     )
 )
$function$;
 END IF;
END
$gate$;
