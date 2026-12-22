-- Cloud-only reporting evidence. No update to product or receipt rows.
-- Server-owned, deliberately outside every POS write / sync payload.
CREATE TABLE private.product_first_costs (
  product_id uuid PRIMARY KEY,
  started_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL,
  unit_cost numeric CHECK (unit_cost > 0 AND unit_cost < 'Infinity'::numeric)
);
ALTER TABLE private.product_first_costs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.product_first_costs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON private.product_first_costs TO authenticated;
CREATE POLICY read_visible_product_first_cost ON private.product_first_costs
FOR SELECT TO authenticated USING (
  unit_cost IS NOT NULL AND (SELECT public.has_perm('can_view_cost_margin'))
  AND EXISTS (SELECT 1 FROM public.products p WHERE p.id = product_id AND p.deleted_at IS NULL)
);

CREATE FUNCTION private.capture_product_first_cost()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  -- A previously priced product cannot start a first-cost window by
  -- subsequently being cleared. NULL is a permanent exclusion marker.
  IF OLD.cost_price > 0 AND NEW.cost_price <= 0 THEN
    INSERT INTO private.product_first_costs VALUES (OLD.id, OLD.created_at, clock_timestamp(), NULL)
    ON CONFLICT (product_id) DO NOTHING;
  ELSIF OLD.cost_price <= 0 AND NEW.cost_price > 0 AND NEW.cost_price < 'Infinity'::numeric THEN
    INSERT INTO private.product_first_costs VALUES (
      OLD.id, OLD.created_at, clock_timestamp(),
      CASE WHEN NOT EXISTS (
        SELECT 1 FROM public.sale_items si
        WHERE si.product_id = OLD.id AND si.unit_cost > 0 AND nullif(si.variant_code, '') IS NULL
      ) THEN NEW.cost_price END
    ) ON CONFLICT (product_id) DO NOTHING;
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION private.capture_product_first_cost() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER capture_product_first_cost AFTER UPDATE OF cost_price ON public.products
  FOR EACH ROW WHEN (OLD.cost_price IS DISTINCT FROM NEW.cost_price)
  EXECUTE FUNCTION private.capture_product_first_cost();

-- Bind the private relation at creation. No new schema USAGE, exposed
-- privileged function, or trust in a caller-supplied product record.
CREATE FUNCTION public.initial_purchase_cost(p public.products)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
RETURN (SELECT jsonb_build_object('cost', e.unit_cost, 'from', e.started_at, 'until', e.recorded_at)
        FROM private.product_first_costs e
        WHERE e.product_id = p.id AND e.unit_cost IS NOT NULL);
REVOKE ALL ON FUNCTION public.initial_purchase_cost(public.products) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.initial_purchase_cost(public.products) TO authenticated;
NOTIFY pgrst, 'reload schema';
