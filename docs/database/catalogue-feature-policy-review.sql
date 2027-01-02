-- REVIEW DRAFT ONLY: not a migration and not applied to any hosted database.
-- Transaction ownership belongs to the eventual migration runner.
-- Scope: statement-local permission evaluation; no role, grant or row changes.
DO $guard$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname='public' AND tablename='products' AND policyname='staff_feature_read'
      AND permissive='RESTRICTIVE' AND cmd='SELECT'
      AND roles=ARRAY['authenticated']::name[] AND with_check IS NULL
      AND qual=$predicate$(has_perm('can_process_sale'::text) OR has_perm('can_view_inventory'::text) OR has_perm('can_add_new_product'::text) OR has_perm('can_edit_product_details'::text) OR has_perm('can_adjust_stock'::text) OR has_perm('can_receive_purchase_order'::text) OR has_perm('can_create_transfer'::text) OR has_perm('can_receive_transfer'::text) OR has_perm('can_approve_transfer'::text) OR has_perm('can_view_sales_reports'::text) OR has_perm('can_view_dashboard'::text))$predicate$
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid='public.has_perm(text)'::regprocedure AND provolatile='s' AND prosecdef
  ) THEN
    RAISE EXCEPTION 'Product feature policy or permission function changed; review before applying';
  END IF;
END
$guard$;

ALTER POLICY staff_feature_read ON public.products USING (
  (SELECT public.has_perm('can_process_sale')
    OR public.has_perm('can_view_inventory')
    OR public.has_perm('can_add_new_product')
    OR public.has_perm('can_edit_product_details')
    OR public.has_perm('can_adjust_stock')
    OR public.has_perm('can_receive_purchase_order')
    OR public.has_perm('can_create_transfer')
    OR public.has_perm('can_receive_transfer')
    OR public.has_perm('can_approve_transfer')
    OR public.has_perm('can_view_sales_reports')
    OR public.has_perm('can_view_dashboard'))
);
