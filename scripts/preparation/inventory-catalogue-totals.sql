-- Read-only Inventory totals. The Worker checks the current staff and branch
-- authority before calling the RPC. No product or synchronization rows change.
CREATE INDEX IF NOT EXISTS products_inventory_catalogue_owner_idx
 ON public.products(owner_store_id) WHERE deleted_at IS NULL;

CREATE OR REPLACE FUNCTION private.inventory_catalogue_totals(p_branch text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 WITH target AS MATERIALIZED (
  SELECT id,NULLIF(btrim(group_id),'') AS cluster,
         public.branch_catalogue_is_private(id) AS private_catalogue
  FROM public.stores
  WHERE id=p_branch AND is_active IS TRUE AND deleted_at IS NULL AND archived_at IS NULL
 ), owner_scope AS MATERIALIZED (
  SELECT s.id
  FROM target t CROSS JOIN public.stores s
  WHERE s.id=t.id OR
    (t.cluster IS NOT NULL AND NULLIF(btrim(s.group_id),'')=t.cluster) OR
    (t.cluster IS NULL AND NULLIF(btrim(s.group_id),'') IS NULL
     AND NOT t.private_catalogue AND NOT public.branch_catalogue_is_private(s.id))
 ), destinations AS MATERIALIZED (
  SELECT s.id
  FROM target t CROSS JOIN public.stores s
  WHERE s.id=t.id OR (t.cluster IS NOT NULL AND NULLIF(btrim(s.group_id),'')=t.cluster)
 ), adopted AS MATERIALIZED (
  SELECT i.product_id
  FROM destinations d JOIN public.stock_transfers tr ON tr.to_store_id=d.id
  JOIN public.stock_transfer_items i ON i.transfer_id=tr.id
  WHERE tr.posted_at IS NOT NULL AND tr.status IN ('completed','completed_with_discrepancy')
    AND COALESCE(i.quantity_verified,i.quantity_received,0)>0
  UNION
  SELECT r.product_id FROM destinations d
  JOIN public.verified_purchase_catalogue_receipts r ON r.store_id=d.id
 ), legacy_shared AS MATERIALIZED (
  SELECT NOT t.private_catalogue AND (SELECT count(DISTINCT NULLIF(btrim(s.group_id),''))<=1
   FROM public.stores s) AS allowed FROM target t
 ), eligible AS (
  SELECT p.stock_by_store
  FROM target t CROSS JOIN public.products p
  WHERE p.deleted_at IS NULL AND (
   p.owner_store_id IN (SELECT id FROM owner_scope)
   OR p.id IN (SELECT product_id FROM adopted)
   OR (NULLIF(btrim(p.owner_store_id),'') IS NULL AND (
    (SELECT allowed FROM legacy_shared)
    OR EXISTS (SELECT 1
     FROM jsonb_each_text(CASE WHEN jsonb_typeof(p.stock_by_store)='object'
       THEN p.stock_by_store ELSE '{}'::jsonb END) stock
     JOIN destinations d ON lower(d.id)=lower(btrim(stock.key))
     WHERE CASE WHEN stock.value ~ '^-?[0-9]+([.][0-9]+)?$' THEN stock.value::numeric<>0 ELSE false END)
   ))
  )
 ), counts AS (
  SELECT count(*) AS total, count(*) FILTER (WHERE balance.quantity>0) AS active
  FROM eligible p
  CROSS JOIN LATERAL (
   SELECT coalesce(sum(CASE
     WHEN btrim(value) ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)$' THEN btrim(value)::numeric
     ELSE 0 END),0) AS quantity
   FROM jsonb_each_text(CASE WHEN jsonb_typeof(p.stock_by_store)='object'
     THEN p.stock_by_store ELSE '{}'::jsonb END) stock
   WHERE btrim(stock.key)=p_branch OR (
    p_branch ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    AND lower(btrim(stock.key))=lower(p_branch))
  ) balance
 )
 SELECT jsonb_build_object('branchId',t.id,'total',c.total,'active',c.active,'archived',c.total-c.active)
 FROM target t CROSS JOIN counts c
$fn$;
REVOKE ALL ON FUNCTION private.inventory_catalogue_totals(text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.inventory_catalogue_totals(text) TO service_role;

CREATE OR REPLACE FUNCTION public.pos_inventory_catalogue_totals(p_branch text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $fn$
 SELECT private.inventory_catalogue_totals(p_branch)
$fn$;
REVOKE ALL ON FUNCTION public.pos_inventory_catalogue_totals(text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pos_inventory_catalogue_totals(text) TO service_role;
NOTIFY pgrst,'reload schema';
