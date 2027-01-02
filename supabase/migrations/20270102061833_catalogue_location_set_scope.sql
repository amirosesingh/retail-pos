-- REVIEW DRAFT ONLY. Not a migration. Beta-only review; no data or grant changes.
-- Precompute location relationships using the existing exact predicates.
DO $guard$
BEGIN
 IF NOT EXISTS (
  SELECT 1 FROM pg_catalog.pg_proc p
  WHERE p.oid='public.readable_catalogue_product_ids()'::regprocedure
    AND p.prosecdef AND p.provolatile='s'
    AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(replace(p.prosrc,chr(13),''),'UTF8')),'hex')
        = '588dd2e5991a40db9799da2f9abc8be89fcd89c80ac7990318b2940a6c79e562'
 ) THEN RAISE EXCEPTION 'Catalogue visibility changed; review before applying'; END IF;
END
$guard$;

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
  SELECT s.id,public.branch_catalogue_is_private(s.id) AS private
  FROM public.stores s
 ), cluster_count AS MATERIALIZED (
  SELECT count(DISTINCT NULLIF(btrim(s.group_id),'')) AS total FROM public.stores s
 ), authorized_owners AS MATERIALIZED (
  SELECT owner.id FROM public.stores owner WHERE EXISTS (
   SELECT 1 FROM authorized_branches target
   WHERE owner.id=target.id
    OR (NULLIF(btrim(owner.group_id),'') IS NOT NULL AND btrim(owner.group_id)=btrim(target.group_id))
    OR (NULLIF(btrim(owner.group_id),'') IS NULL AND NULLIF(btrim(target.group_id),'') IS NULL
        AND NOT (SELECT privacy.private FROM branch_privacy privacy WHERE privacy.id=owner.id)
        AND NOT (SELECT privacy.private FROM branch_privacy privacy WHERE privacy.id=target.id))
  )
 ), authorized_stock_keys AS MATERIALIZED (
  SELECT DISTINCT lower(evidence.id) AS stock_key FROM public.stores evidence WHERE EXISTS (
   SELECT 1 FROM authorized_branches target
   WHERE evidence.id=target.id
      OR (NULLIF(btrim(target.group_id),'') IS NOT NULL AND btrim(evidence.group_id)=btrim(target.group_id))
  )
 ), received_catalogue AS MATERIALIZED (
  SELECT i.product_id,destination.id,destination.group_id
  FROM public.stock_transfer_items i
  JOIN public.stock_transfers t ON t.id=i.transfer_id
  JOIN public.stores destination ON destination.id=t.to_store_id
  WHERE t.posted_at IS NOT NULL AND t.status IN ('completed','completed_with_discrepancy')
    AND COALESCE(i.quantity_verified,i.quantity_received,0)>0
  UNION ALL
  SELECT receipt.product_id,destination.id,destination.group_id
  FROM public.verified_purchase_catalogue_receipts receipt
  JOIN public.stores destination ON destination.id=receipt.store_id
 ), authorized_receipts AS MATERIALIZED (
  SELECT DISTINCT received.product_id
  FROM received_catalogue received
  WHERE EXISTS (
   SELECT 1 FROM authorized_branches target
   WHERE received.id=target.id
      OR (NULLIF(btrim(target.group_id),'') IS NOT NULL
          AND btrim(received.group_id)=btrim(target.group_id))
  )
 )
 SELECT p.id FROM public.products p
 LEFT JOIN authorized_owners owner ON owner.id=p.owner_store_id
 LEFT JOIN authorized_receipts eligible ON eligible.product_id=p.id
 WHERE (SELECT public.is_staff_now()) AND (
  eligible.product_id IS NOT NULL OR owner.id IS NOT NULL OR
  (NULLIF(btrim(p.owner_store_id),'') IS NULL AND (
   EXISTS (
    SELECT 1 FROM jsonb_each_text(COALESCE(p.stock_by_store,'{}'::jsonb)) stock
    WHERE lower(stock.key) IN (SELECT stock_key FROM authorized_stock_keys)
      AND CASE WHEN stock.value ~ '^-?[0-9]+([.][0-9]+)?$' THEN stock.value::numeric<>0 ELSE false END
   )
   OR (SELECT EXISTS (
    SELECT 1 FROM authorized_branches target
    WHERE NOT (SELECT privacy.private FROM branch_privacy privacy WHERE privacy.id=target.id)
      AND (SELECT total FROM cluster_count)<=1
   ))
  ))
 )
$fn$;
