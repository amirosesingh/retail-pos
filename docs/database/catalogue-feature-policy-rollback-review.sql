-- REVIEW DRAFT ONLY: restore the exact previous predicate; no row changes.
ALTER POLICY staff_feature_read ON public.products USING (
  public.has_perm('can_process_sale')
    OR public.has_perm('can_view_inventory')
    OR public.has_perm('can_add_new_product')
    OR public.has_perm('can_edit_product_details')
    OR public.has_perm('can_adjust_stock')
    OR public.has_perm('can_receive_purchase_order')
    OR public.has_perm('can_create_transfer')
    OR public.has_perm('can_receive_transfer')
    OR public.has_perm('can_approve_transfer')
    OR public.has_perm('can_view_sales_reports')
    OR public.has_perm('can_view_dashboard')
);
