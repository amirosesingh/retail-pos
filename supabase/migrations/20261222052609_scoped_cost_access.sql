-- Scope one evidence row by its stored product ID. Re-entering products RLS
-- here previously built the entire readable catalogue once per projected row.
-- The runner owns the transaction. No catalogue, cost or sale rows are updated.
CREATE FUNCTION private.cost_catalogue_access(p_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $function$
 SELECT EXISTS (
   SELECT 1 FROM public.products p
   WHERE p.id=p_id AND p.deleted_at IS NULL
     AND (SELECT public.is_staff_now())
     AND (SELECT public.has_perm('can_view_cost_margin'))
     AND (
       EXISTS (SELECT 1 FROM public.stores s
         WHERE public.user_has_store_access(s.id)
           AND public.product_available_in_catalogue(p.id,s.id))
       OR cardinality(public.verified_receiving_catalogue_store_ids(p))>0
     )
 )
$function$;
REVOKE ALL ON FUNCTION private.cost_catalogue_access(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.cost_catalogue_access(uuid) TO authenticated;
ALTER POLICY read_visible_product_first_cost ON private.product_first_costs
 USING (unit_cost IS NOT NULL AND private.cost_catalogue_access(product_id));
