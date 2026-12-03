-- Install after the reviewed recorded continuation. The runner owns the
-- transaction. This extends central recorded-time reports for database openings.
-- It changes no operational stock, writer grants, or effective-time coverage.
CREATE OR REPLACE FUNCTION private.stock_history_reconciled_recorded_through(p_branch text) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 WITH opening AS MATERIALIZED (
  SELECT b.id,b.store_id,b.cutoff_ticks,b.source_cursor,b.expected_pairs,h.committed_cursor
  FROM public.stock_history_heads h
  JOIN public.stock_history_baselines b ON (b.id,b.store_id)=(h.baseline_id,h.store_id)
  JOIN private.stock_history_cutover_scope g ON g.store_id=b.store_id
   AND g.project_origin=b.terminal_watermarks->>'projectOrigin' AND to_jsonb(g)->>'retired_at' IS NULL
  WHERE h.store_id=p_branch AND h.coverage_state='incomplete' AND h.coverage_from_ticks=b.cutoff_ticks
   AND h.coverage_through_ticks=b.cutoff_ticks AND b.opening_kind='system_snapshot' AND b.verification_state='verified'
   AND b.terminal_watermarks->>'kind'='fenced_rollout_snapshot'
   AND b.terminal_watermarks->>'sourceCursor'=b.source_cursor::text
   AND EXISTS(SELECT FROM private.stock_history_cutover_leases l
    WHERE (l.id,l.store_id,l.cutoff_at)=(b.id,b.store_id,b.cutoff_at_raw)
     AND l.armed_at IS NOT NULL AND l.released_at IS NOT NULL AND l.expired_write_at IS NULL)
   AND b.evidence_hash=encode(sha256(convert_to(b.terminal_watermarks::text,'UTF8')),'hex')
   AND h.committed_cursor-b.source_cursor BETWEEN 1 AND 20000 AND b.expected_pairs BETWEEN 1 AND 10000
   AND private.stock_history_cutover_guard_ready(g.store_id,g.cluster_id)
   AND private.stock_history_opening_capture_ready()
 ), opening_rows AS MATERIALIZED (
  SELECT o.product_id,o.quantity FROM opening b JOIN public.stock_history_openings o
   ON (o.baseline_id,o.store_id)=(b.id,b.store_id)
 ), prefix AS MATERIALIZED (
  SELECT m.id,m.store_id,m.product_id,m.ingested_cursor,m.ingested_at,m.quantity_delta,
   m.payload_hash,m.payload_json,m.terminal_id,
   lag(m.ingested_at) OVER(ORDER BY m.ingested_cursor) previous_ingested_at,
   o.quantity+COALESCE(sum(m.quantity_delta) OVER(PARTITION BY m.product_id ORDER BY m.ingested_cursor
    ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0) expected_before
  FROM opening b JOIN public.stock_history_movements m ON m.store_id=b.store_id
   AND m.ingested_cursor>b.source_cursor AND m.ingested_cursor<=b.committed_cursor
  LEFT JOIN opening_rows o ON o.product_id=m.product_id
 ), linked_effects AS MATERIALIZED (
  SELECT m.id,e.id effect_id,e.accepted_at,e.previous_quantity,e.next_quantity,e.quantity_delta,
   lag(e.next_quantity) OVER(PARTITION BY m.id ORDER BY e.accepted_at,e.id) previous_end,
   lag(e.accepted_at) OVER(PARTITION BY m.id ORDER BY e.accepted_at,e.id) prior_at
  FROM prefix m
  JOIN private.stock_history_effect_coverage c ON c.movement_id=m.id
  JOIN private.stock_history_accepted_effects e ON (e.id,e.store_id,e.product_id)=(c.effect_id,m.store_id,m.product_id)
 ), effects AS MATERIALIZED (
  SELECT id,array_agg(effect_id ORDER BY effect_id) ids,
   (array_agg(previous_quantity ORDER BY accepted_at,effect_id))[1] first_quantity,
   (array_agg(next_quantity ORDER BY accepted_at DESC,effect_id DESC))[1] last_quantity,
   max(accepted_at) last_effect_at,sum(quantity_delta) delta,
   bool_and(prior_at IS NULL OR (prior_at<accepted_at AND previous_end=previous_quantity)) linked
  FROM linked_effects GROUP BY id
 ), validated AS MATERIALIZED (
  SELECT m.id FROM prefix m JOIN effects e ON e.id=m.id
  JOIN private.stock_history_claim_receipts r ON (r.movement_id,r.store_id,r.terminal_id,r.ingested_cursor,r.accepted_at)
   =(m.id,m.store_id,m.terminal_id,m.ingested_cursor,m.ingested_at)
  WHERE r.payload_hash=m.payload_hash AND convert_to(r.payload_json,'UTF8')=convert_to(m.payload_json,'UTF8')
   AND m.payload_hash=encode(sha256(convert_to(m.payload_json,'UTF8')),'hex')
   AND r.effect_ids=e.ids AND e.linked AND e.first_quantity=m.expected_before
   AND e.last_quantity=m.expected_before+m.quantity_delta AND e.delta=m.quantity_delta
   AND e.last_effect_at<=m.ingested_at AND m.ingested_at<=statement_timestamp()
   AND (m.previous_ingested_at IS NULL OR m.previous_ingested_at<m.ingested_at)
 ), last_move AS MATERIALIZED (
  SELECT DISTINCT ON(product_id) product_id,expected_before+quantity_delta quantity
  FROM prefix ORDER BY product_id,ingested_cursor DESC
 ), balance_check AS (
  SELECT o.product_id,
   CASE WHEN p.id IS NULL OR jsonb_typeof(p.stock_by_store) IS DISTINCT FROM 'object' THEN NULL
    WHEN NOT p.stock_by_store?p_branch THEN 0
    WHEN jsonb_typeof(p.stock_by_store->p_branch) NOT IN('number','string')
     OR (p.stock_by_store->>p_branch)!~'^-?(0|[1-9][0-9]{0,37})$' THEN NULL
    ELSE (p.stock_by_store->>p_branch)::numeric END authoritative,
   COALESCE(m.quantity,o.quantity) reconstructed
  FROM opening_rows o LEFT JOIN public.products p ON p.id=o.product_id
  LEFT JOIN last_move m ON m.product_id=o.product_id
 )
 SELECT private.stock_history_ticks(private.stock_history_cutover_utc((SELECT max(ingested_at) FROM prefix)))
 FROM opening b
 CROSS JOIN LATERAL (SELECT private.stock_history_capture_state(b.store_id,b.id) capture) evidence
 WHERE (SELECT count(*) FROM opening_rows)=b.expected_pairs
  AND (SELECT count(*) FROM validated)=b.committed_cursor-b.source_cursor
  AND NOT EXISTS(SELECT 1 FROM prefix m WHERE private.stock_history_ticks(private.stock_history_cutover_utc(m.ingested_at))<=b.cutoff_ticks)
  AND evidence.capture->>'unvalidatedEffects'='0' AND evidence.capture->>'captureGaps'='0'
  AND NOT EXISTS(SELECT 1 FROM balance_check q WHERE q.authoritative IS DISTINCT FROM q.reconstructed)
  AND NOT EXISTS(SELECT 1 FROM public.products p WHERE (public.product_available_in_catalogue(p.id,b.store_id)
   OR (p.stock_by_store?b.store_id AND p.stock_by_store->>b.store_id IS DISTINCT FROM '0'))
   AND NOT EXISTS(SELECT 1 FROM opening_rows o WHERE o.product_id=p.id));
$fn$;
REVOKE ALL ON FUNCTION private.stock_history_reconciled_recorded_through(text) FROM PUBLIC,anon,authenticated,service_role;

DO $install$
DECLARE
 signature regprocedure:=to_regprocedure('private.stock_history_recorded_through(text)');
 definition text;
 body text;
 normalized text;
 next_body text;
 prefix text:=E'\n WITH prior_reader AS MATERIALIZED (';
 suffix text:=$reader$)
 SELECT CASE WHEN EXISTS(SELECT FROM public.stock_history_heads h JOIN public.stock_history_baselines b
  ON (b.id,b.store_id)=(h.baseline_id,h.store_id)
  WHERE h.store_id=p_branch AND b.opening_kind='system_snapshot')
 THEN private.stock_history_reconciled_recorded_through(p_branch) ELSE (SELECT * FROM prior_reader) END
$reader$;
 reviewed text[]:=ARRAY['492a2b551cb5f8a940a67d0b0c8c7af0','806d7fbca81031d27c685380f1d67ca4'];
BEGIN
 IF signature IS NULL THEN RAISE EXCEPTION 'STOCK_HISTORY_RECONCILED_CONTINUATION_DEPENDENCY'; END IF;
 SELECT prosrc,pg_get_functiondef(oid) INTO STRICT body,definition FROM pg_proc WHERE oid=signature;
 normalized:=replace(body,E'\r\n',E'\n');
 IF left(normalized,length(prefix))=prefix THEN
  IF NOT md5(substring(normalized FROM length(prefix)+1 FOR greatest(0,length(normalized)-length(prefix)-length(suffix))))=ANY(reviewed)
   OR right(normalized,length(suffix)) IS DISTINCT FROM suffix
  THEN RAISE EXCEPTION 'STOCK_HISTORY_RECONCILED_CONTINUATION_DEPENDENCY'; END IF;
  RETURN;
 END IF;
 IF NOT md5(normalized)=ANY(reviewed) THEN
  RAISE EXCEPTION 'STOCK_HISTORY_RECONCILED_CONTINUATION_DEPENDENCY';
 END IF;
 next_body:=prefix||normalized||suffix;
 EXECUTE replace(definition,body,next_body);
END $install$;
