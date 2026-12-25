-- One transaction per reviewed workbook batch. The existing writers own
-- authorization, revision checks, product creation and durable replay.
CREATE FUNCTION public.save_visibility_import(req jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $fn$
DECLARE
  pricing jsonb := req->'pricing';
  prices jsonb := pricing->'items';
  result jsonb;
  receipt jsonb;
  op uuid := (req->>'operation')::uuid;
BEGIN
  IF op IS NULL OR req->>'version' IS DISTINCT FROM '2'
    OR coalesce(req->>'scope','') NOT IN ('branch','cluster')
    OR req->'hidden' IS DISTINCT FROM 'true'::jsonb OR req ? 'correct'
    OR coalesce(pricing->>'scope','') NOT IN ('branch','shared')
    OR jsonb_typeof(req->'items') IS DISTINCT FROM 'array'
    OR jsonb_array_length(req->'items') NOT BETWEEN 1 AND 100
    OR jsonb_typeof(prices) IS DISTINCT FROM 'array'
    OR jsonb_array_length(prices) NOT BETWEEN 1 AND 100
    OR jsonb_typeof(pricing->'plan') IS DISTINCT FROM 'array'
    OR jsonb_array_length(pricing->'plan') <> jsonb_array_length(prices)
  THEN RAISE EXCEPTION 'Review the selected prices and report locations again.'; END IF;

  IF EXISTS (
    SELECT FROM jsonb_array_elements(prices) p
    WHERE jsonb_typeof(p->'values'->'price') IS DISTINCT FROM 'number'
      OR (p->'values') - 'price' <> '{}'::jsonb
      OR NOT EXISTS (
        SELECT FROM jsonb_array_elements(req->'items') i
        WHERE i->>'id'=p->>'id' AND i->'line'=p->'line' AND NOT (i ? 'price')
      )
  ) THEN RAISE EXCEPTION 'Choose only regular selling prices for matching existing products.'; END IF;

  -- Include the exact price review in the visibility receipt too. A lost
  -- response can replay only the identical pair of decisions.
  result := public.sales_report_visibility(req);
  receipt := public.review_catalogue_sheet(req->>'branch',
    jsonb_build_object('staff',req->>'staff','scope',pricing->>'scope','items',prices),
    op, pricing->'plan');
  IF result->>'operation' IS DISTINCT FROM op::text
    OR (result->>'count')::integer IS DISTINCT FROM jsonb_array_length(req->'items')
    OR receipt->>'operation' IS DISTINCT FROM op::text
    OR receipt->'plan' IS DISTINCT FROM pricing->'plan'
  THEN RAISE EXCEPTION 'Could not confirm this price review.'; END IF;
  RETURN result || jsonb_build_object('priceCount',jsonb_array_length(prices));
END $fn$;
REVOKE ALL ON FUNCTION public.save_visibility_import(jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_visibility_import(jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
