-- Restore catalogue membership from an accepted posted purchase receipt.
-- This derives visibility from existing evidence. It changes no business rows.

CREATE OR REPLACE VIEW public.verified_purchase_catalogue_receipts AS
 SELECT DISTINCT line.product_id, movement.store_id
 FROM public.purchase_order_items line
 JOIN public.purchase_orders receipt ON receipt.id=line.po_id
 JOIN public.item_activity_logs movement ON movement.product_id=line.product_id
  AND movement.activity_type='receive'
  AND movement.reference=COALESCE(NULLIF(receipt.reference,''),receipt.po_number)
  -- Match the existing receivingActivityRows child UUID (group 4), in addition
  -- to its reference. A reused legacy invoice number alone is not evidence.
  AND left(movement.id::text,25)=substr(receipt.id::text,1,14)||'4'||
    substr(receipt.id::text,16,4)||'a'||substr(receipt.id::text,21,4)||'4'
 JOIN public.stock_delta_applied accepted ON accepted.movement_id=movement.id
  AND accepted.product_id=line.product_id AND accepted.store_id=movement.store_id
  AND accepted.delta=movement.quantity_delta
 WHERE receipt.status='posted' AND line.quantity_received>0
  AND movement.quantity_delta>0;
REVOKE ALL ON public.verified_purchase_catalogue_receipts FROM PUBLIC,anon,authenticated,service_role;

-- Preserve the existing ownership, transfer and legacy-stock rules.
CREATE OR REPLACE FUNCTION public.product_available_in_catalogue(p_product uuid, p_branch text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $fn$
 SELECT EXISTS (
  SELECT 1 FROM public.products p JOIN public.stores target ON target.id=p_branch
  LEFT JOIN public.stores owner ON owner.id=p.owner_store_id
  WHERE p.id=p_product AND (
   p.owner_store_id=target.id
   OR (NULLIF(btrim(owner.group_id),'') IS NOT NULL AND btrim(owner.group_id)=btrim(target.group_id))
   OR (owner.id IS NOT NULL AND NULLIF(btrim(owner.group_id),'') IS NULL AND NULLIF(btrim(target.group_id),'') IS NULL
       AND NOT public.branch_catalogue_is_private(owner.id) AND NOT public.branch_catalogue_is_private(target.id))
   OR EXISTS (
    SELECT 1 FROM public.stock_transfer_items i
    JOIN public.stock_transfers t ON t.id=i.transfer_id
    JOIN public.stores destination ON destination.id=t.to_store_id
    WHERE i.product_id=p.id AND t.posted_at IS NOT NULL
      AND t.status IN ('completed','completed_with_discrepancy')
      AND COALESCE(i.quantity_verified,i.quantity_received,0)>0
      AND (destination.id=target.id OR (NULLIF(btrim(target.group_id),'') IS NOT NULL AND btrim(destination.group_id)=btrim(target.group_id)))
   )
   OR EXISTS (
    SELECT 1 FROM public.verified_purchase_catalogue_receipts receipt
    JOIN public.stores destination ON destination.id=receipt.store_id
    WHERE receipt.product_id=p.id
     AND (destination.id=target.id OR (NULLIF(btrim(target.group_id),'') IS NOT NULL
          AND btrim(destination.group_id)=btrim(target.group_id)))
   )
   OR (NULLIF(btrim(p.owner_store_id),'') IS NULL AND (
    EXISTS (
     SELECT 1 FROM jsonb_each_text(COALESCE(p.stock_by_store,'{}'::jsonb)) stock
     JOIN public.stores evidence ON lower(evidence.id)=lower(stock.key)
     WHERE (evidence.id=target.id OR (NULLIF(btrim(target.group_id),'') IS NOT NULL AND btrim(evidence.group_id)=btrim(target.group_id)))
       AND CASE WHEN stock.value ~ '^-?[0-9]+([.][0-9]+)?$' THEN stock.value::numeric<>0 ELSE false END
    )
    OR (NOT public.branch_catalogue_is_private(target.id) AND (SELECT count(DISTINCT NULLIF(btrim(s.group_id),'')) FROM public.stores s)<=1)
   ))
  )
 )
$fn$;

CREATE OR REPLACE FUNCTION public.readable_catalogue_product_ids()
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $fn$
 WITH authorized_branches AS MATERIALIZED (
  SELECT s.id,s.group_id FROM public.stores s
  WHERE public.user_has_store_access(s.id)
 ), branch_privacy AS MATERIALIZED (
  -- Resolve the legacy and scoped JSON settings once per branch, not once
  -- per product/branch pair. Reuse the exact existing precedence semantics.
  SELECT s.id,public.branch_catalogue_is_private(s.id) AS private
  FROM public.stores s
 ), cluster_count AS MATERIALIZED (
  SELECT count(DISTINCT NULLIF(btrim(s.group_id),'')) AS total FROM public.stores s
 ), received_catalogue AS MATERIALIZED (
  SELECT DISTINCT i.product_id,destination.id,destination.group_id
  FROM public.stock_transfer_items i
  JOIN public.stock_transfers t ON t.id=i.transfer_id
  JOIN public.stores destination ON destination.id=t.to_store_id
  WHERE t.posted_at IS NOT NULL AND t.status IN ('completed','completed_with_discrepancy')
    AND COALESCE(i.quantity_verified,i.quantity_received,0)>0
  UNION
  SELECT receipt.product_id,destination.id,destination.group_id
  FROM public.verified_purchase_catalogue_receipts receipt
  JOIN public.stores destination ON destination.id=receipt.store_id
 )
 SELECT p.id FROM public.products p
 LEFT JOIN public.stores owner ON owner.id=p.owner_store_id
 WHERE (SELECT public.is_staff_now()) AND EXISTS (
  SELECT 1 FROM authorized_branches target
  WHERE p.owner_store_id=target.id
   OR (NULLIF(btrim(owner.group_id),'') IS NOT NULL AND btrim(owner.group_id)=btrim(target.group_id))
   OR (owner.id IS NOT NULL AND NULLIF(btrim(owner.group_id),'') IS NULL AND NULLIF(btrim(target.group_id),'') IS NULL
       AND NOT (SELECT privacy.private FROM branch_privacy privacy WHERE privacy.id=owner.id)
       AND NOT (SELECT privacy.private FROM branch_privacy privacy WHERE privacy.id=target.id))
   OR EXISTS (
    SELECT 1 FROM received_catalogue received WHERE received.product_id=p.id
      AND (received.id=target.id OR (NULLIF(btrim(target.group_id),'') IS NOT NULL AND btrim(received.group_id)=btrim(target.group_id)))
   )
   OR (NULLIF(btrim(p.owner_store_id),'') IS NULL AND (
    EXISTS (
     SELECT 1 FROM jsonb_each_text(COALESCE(p.stock_by_store,'{}'::jsonb)) stock
     JOIN public.stores evidence ON lower(evidence.id)=lower(stock.key)
     WHERE (evidence.id=target.id OR (NULLIF(btrim(target.group_id),'') IS NOT NULL AND btrim(evidence.group_id)=btrim(target.group_id)))
       AND CASE WHEN stock.value ~ '^-?[0-9]+([.][0-9]+)?$' THEN stock.value::numeric<>0 ELSE false END
    )
    OR (NOT (SELECT privacy.private FROM branch_privacy privacy WHERE privacy.id=target.id)
        AND (SELECT total FROM cluster_count)<=1)
   ))
 )
$fn$;

-- PostgREST computed field for the signed-in product catalogue. Derive the
-- current authorized catalogue IDs instead of exposing private receipt stores.
-- Looking up a supplied row ID cannot disclose receipt data outside its scope.
CREATE OR REPLACE FUNCTION public.verified_receiving_catalogue_store_ids(p public.products)
RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 SELECT ARRAY(
  SELECT target.id
  FROM public.stores target
  WHERE (SELECT public.is_staff_now())
   AND public.user_has_store_access(target.id)
   AND EXISTS (SELECT 1 FROM public.products stored WHERE stored.id=p.id AND stored.deleted_at IS NULL)
   AND EXISTS (
    SELECT 1 FROM public.verified_purchase_catalogue_receipts receipt
    JOIN public.stores destination ON destination.id=receipt.store_id
    WHERE receipt.product_id=p.id
     AND (destination.id=target.id OR (NULLIF(btrim(target.group_id),'') IS NOT NULL
          AND btrim(destination.group_id)=btrim(target.group_id)))
   )
  ORDER BY target.id
 )
$fn$;
REVOKE ALL ON FUNCTION public.verified_receiving_catalogue_store_ids(public.products) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.verified_receiving_catalogue_store_ids(public.products) TO authenticated,service_role;

NOTIFY pgrst,'reload schema';
