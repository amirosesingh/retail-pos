-- Schema-only follow-up for automatic coverage after an audited opening.
-- Apply after the audited retired-till and location automation schemas.
DO $dependencies$
BEGIN
 IF to_regprocedure('private.stock_history_audited_cutoff(text,uuid)') IS NULL
  OR to_regprocedure('private.stock_history_audited_capture_state(text,uuid,boolean)') IS NULL
  OR to_regprocedure('public.pos_stock_history_automation_tick(text)') IS NULL
 THEN RAISE EXCEPTION 'STOCK_AUTOMATION_AUDITED_CONTINUATION_DEPENDENCY'; END IF;
END $dependencies$;

CREATE OR REPLACE FUNCTION private.stock_history_automation_writers_confirmed(
 p_project text,p_branch text,p_through numeric
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 WITH location AS MATERIALIZED (
  SELECT s.id,s.parent_id,s.group_id,s.location_type
  FROM public.stores s WHERE s.id=p_branch AND s.is_active IS TRUE AND s.archived_at IS NULL AND s.deleted_at IS NULL
 ), retired AS MATERIALIZED (
  SELECT a.retired_terminal_ids,a.known_roster
  FROM location l JOIN public.stock_history_heads h ON h.store_id=l.id
  JOIN public.stock_history_baselines b ON (b.id,b.store_id)=(h.baseline_id,h.store_id)
  JOIN private.stock_history_retired_opening_audits a ON (a.stocktake_id,a.store_id,a.project_origin)=(b.id,b.store_id,p_project)
  WHERE b.cutoff_ticks<=p_through AND private.stock_history_audited_cutoff(b.store_id,b.id) IS NOT NULL
 ), roster AS MATERIALIZED (
  -- A published audit excludes only the same revoked registrations it names.
  -- Changes to the roster, scope or target cutoff are checked again.
  SELECT COALESCE(jsonb_agg(w.member ORDER BY (w.member->>0) COLLATE "C")
    FILTER (WHERE w.member IS NOT NULL AND NOT EXISTS (
     SELECT FROM retired a WHERE (w.member->>0)::uuid=ANY(a.retired_terminal_ids)
       AND w.member->>2='revoked' AND w.member->>3 IS NOT NULL
       AND a.known_roster @> jsonb_build_array(w.member)
    )), '[]'::jsonb) members
  FROM location l LEFT JOIN LATERAL jsonb_array_elements(private.stock_history_opening_claimed_roster(l.id)) w(member) ON true
 ), related_writer AS MATERIALIZED (
  SELECT EXISTS (
   SELECT 1 FROM location l JOIN public.stores s ON s.id<>l.id
    AND (s.id=l.parent_id OR s.parent_id=l.id OR (l.location_type IN ('central_warehouse','sub_warehouse')
      AND s.group_id=l.group_id))
   JOIN public.terminal_tokens t ON t.location_id=s.id
   WHERE t.is_claimed OR t.claimed_at IS NOT NULL
  ) AS unaccounted
 ), enrolled AS MATERIALIZED (
  SELECT e.terminal_id::text terminal_id,e.database_id
  FROM private.stock_history_cutover_enrollment e
  JOIN private.stock_history_cutover_scope g ON g.store_id=e.store_id AND g.project_origin=p_project
  WHERE e.store_id=p_branch AND g.retired_at IS NULL
 ), latest AS MATERIALIZED (
  SELECT e.*,r.challenge_id,r.accepted_at,c.issued_at,c.expires_at FROM enrolled e
  CROSS JOIN LATERAL (
   SELECT f.challenge_id,f.accepted_at FROM private.stock_history_frontier_receipts f
   WHERE f.project_origin=p_project AND f.store_id=p_branch AND f.terminal_id=e.terminal_id
   ORDER BY f.accepted_at DESC,f.challenge_id DESC LIMIT 1
  ) r JOIN private.stock_history_frontier_challenges c ON c.id=r.challenge_id
 ), accepted AS MATERIALIZED (
  SELECT f.* FROM roster r CROSS JOIN LATERAL private.stock_history_opening_latest_frontiers(p_project,p_branch,
   r.members,'-infinity'::timestamptz,ARRAY(SELECT challenge_id FROM latest WHERE expires_at>statement_timestamp()
    AND private.stock_history_ticks(private.stock_history_cutover_utc(issued_at))>=p_through
    AND private.stock_history_ticks(private.stock_history_cutover_utc(accepted_at))>=p_through)) f
 )
 SELECT COALESCE((
  SELECT CASE
   -- With a parent or shared warehouse, the absent local till is not proof
   -- that the location has no native writers. Shared custody needs evidence.
   WHEN relation.unaccounted OR (s.parent_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.stores p WHERE p.id=s.parent_id)) THEN false
   WHEN jsonb_array_length(r.members)=0 THEN NOT EXISTS(SELECT 1 FROM enrolled)
   WHEN jsonb_array_length(r.members)>16 OR EXISTS(
    SELECT 1 FROM jsonb_array_elements(r.members) w WHERE w->>1 IS DISTINCT FROM 'pc'
     OR (w->>2 IN ('active','used')) IS NOT TRUE OR w->>3 IS NOT NULL
   ) THEN false
   ELSE (SELECT count(*) FROM accepted a JOIN enrolled e ON (a.terminal_id,a.database_guid)=(e.terminal_id,e.database_id))=jsonb_array_length(r.members)
    AND (SELECT count(*) FROM enrolled)=jsonb_array_length(r.members)
   END FROM location s CROSS JOIN roster r CROSS JOIN related_writer relation
 ),false);
$fn$;
REVOKE ALL ON FUNCTION private.stock_history_automation_writers_confirmed(text,text,numeric) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION private.stock_history_automation_quiet_through(
 p_project text,p_branch text,p_ceiling timestamptz
) RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 WITH opening AS MATERIALIZED (
  SELECT b.* FROM public.stock_history_heads h
  JOIN public.stock_history_baselines b ON (b.id,b.store_id)=(h.baseline_id,h.store_id)
  WHERE h.store_id=p_branch AND h.coverage_state='complete' AND b.verification_state='verified'
   AND h.committed_cursor=b.source_cursor AND h.coverage_from_ticks=b.cutoff_ticks
   AND b.terminal_watermarks->>'projectOrigin'=p_project AND b.expected_pairs<=10000
 ), boundary AS MATERIALIZED (
  SELECT private.stock_history_ticks(private.stock_history_cutover_utc(least(p_ceiling,min(last.issued_at)))) through
  FROM private.stock_history_cutover_enrollment e
  CROSS JOIN LATERAL (
   SELECT c.issued_at FROM private.stock_history_frontier_receipts r
   JOIN private.stock_history_frontier_challenges c ON c.id=r.challenge_id
   WHERE (r.project_origin,r.store_id,r.terminal_id)=(p_project,e.store_id,e.terminal_id::text)
   ORDER BY r.accepted_at DESC,r.challenge_id DESC LIMIT 1
  ) last WHERE e.store_id=p_branch
 ), pairs AS MATERIALIZED (
  SELECT o.product_id,o.quantity FROM opening b
  JOIN public.stock_history_openings o ON (o.baseline_id,o.store_id)=(b.id,b.store_id)
 ), checks AS MATERIALIZED (
  SELECT b.*,private.stock_history_audited_capture_state(p_branch,b.id,false) capture FROM opening b
 )
 SELECT boundary.through FROM checks b CROSS JOIN boundary
 WHERE boundary.through>b.cutoff_ticks AND private.stock_history_opening_capture_ready()
  AND private.stock_history_automation_writers_confirmed(p_project,p_branch,boundary.through)
  AND b.capture->>'unvalidatedEffects'='0' AND b.capture->>'captureGaps'='0'
  AND b.expected_pairs=(SELECT count(*) FROM pairs)
  AND NOT EXISTS(
   SELECT 1 FROM pairs o LEFT JOIN public.products p ON p.id=o.product_id
   WHERE (CASE WHEN p.id IS NULL OR jsonb_typeof(p.stock_by_store) IS DISTINCT FROM 'object' THEN NULL
    WHEN NOT p.stock_by_store?p_branch THEN 0
    WHEN (p.stock_by_store->>p_branch)~'^-?(0|[1-9][0-9]{0,37})$'
     AND jsonb_typeof(p.stock_by_store->p_branch) IN('number','string') THEN (p.stock_by_store->>p_branch)::numeric END)
    IS DISTINCT FROM o.quantity)
  AND NOT EXISTS(
   SELECT 1 FROM public.products p WHERE (public.product_available_in_catalogue(p.id,p_branch)
    OR (p.stock_by_store?p_branch AND p.stock_by_store->>p_branch IS DISTINCT FROM '0'))
   AND NOT EXISTS(SELECT 1 FROM pairs o WHERE o.product_id=p.id))
$fn$;
REVOKE ALL ON FUNCTION private.stock_history_automation_quiet_through(text,text,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION private.stock_history_audited_recorded_through(p_branch text) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 WITH opening AS MATERIALIZED (
  SELECT b.id,b.store_id,b.cutoff_ticks,b.source_cursor,b.expected_pairs,h.committed_cursor
  FROM public.stock_history_heads h
  JOIN public.stock_history_baselines b ON (b.id,b.store_id)=(h.baseline_id,h.store_id)
  JOIN private.stock_history_cutover_scope g ON g.store_id=b.store_id
   AND g.project_origin=b.terminal_watermarks->>'projectOrigin' AND to_jsonb(g)->>'retired_at' IS NULL
  WHERE h.store_id=p_branch AND h.coverage_state='incomplete' AND h.coverage_from_ticks=b.cutoff_ticks
   AND h.coverage_through_ticks=b.cutoff_ticks
   AND private.stock_history_audited_cutoff(b.store_id,b.id) IS NOT NULL
   AND h.committed_cursor-b.source_cursor BETWEEN 1 AND 20000 AND b.expected_pairs BETWEEN 1 AND 10000
   AND private.stock_history_cutover_guard_ready(g.store_id,g.cluster_id)
   AND private.stock_history_opening_capture_ready()
 ), opening_rows AS MATERIALIZED (
  SELECT o.product_id,o.quantity FROM opening b JOIN public.stock_history_openings o
   ON (o.baseline_id,o.store_id)=(b.id,b.store_id)
 ), prefix AS MATERIALIZED (
  SELECT m.id,m.store_id,m.product_id,m.ingested_cursor,m.ingested_at,m.quantity_delta,
   m.payload_hash,m.payload_json,m.terminal_id,b.cutoff_ticks,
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
   min(accepted_at) first_effect_at,max(accepted_at) last_effect_at,sum(quantity_delta) delta,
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
   AND private.stock_history_ticks(private.stock_history_cutover_utc(e.first_effect_at))>m.cutoff_ticks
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
 CROSS JOIN LATERAL (SELECT private.stock_history_audited_capture_state(b.store_id,b.id,false) capture) evidence
 WHERE (SELECT count(*) FROM opening_rows)=b.expected_pairs
  AND (SELECT count(*) FROM validated)=b.committed_cursor-b.source_cursor
  AND NOT EXISTS(SELECT 1 FROM prefix m WHERE private.stock_history_ticks(private.stock_history_cutover_utc(m.ingested_at))<=b.cutoff_ticks)
  AND evidence.capture->>'unvalidatedEffects'='0' AND evidence.capture->>'captureGaps'='0'
  AND NOT EXISTS(SELECT 1 FROM balance_check q WHERE q.authoritative IS DISTINCT FROM q.reconstructed)
  AND NOT EXISTS(SELECT 1 FROM public.products p WHERE (public.product_available_in_catalogue(p.id,b.store_id)
   OR (p.stock_by_store?b.store_id AND p.stock_by_store->>b.store_id IS DISTINCT FROM '0'))
   AND NOT EXISTS(SELECT 1 FROM opening_rows o WHERE o.product_id=p.id));
$fn$;
REVOKE ALL ON FUNCTION private.stock_history_audited_recorded_through(text) FROM PUBLIC,anon,authenticated,service_role;

-- Extend a reconciled prefix only through the oldest current writer confirmation.
CREATE OR REPLACE FUNCTION private.stock_history_automation_audited_through(
 p_project text,p_branch text,p_ceiling timestamptz
) RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 WITH prefix AS MATERIALIZED (SELECT private.stock_history_audited_recorded_through(p_branch) last_movement),
 boundary AS MATERIALIZED (
  SELECT private.stock_history_ticks(private.stock_history_cutover_utc(least(p_ceiling,min(last.issued_at)))) through
  FROM private.stock_history_cutover_enrollment e
  CROSS JOIN LATERAL (
   SELECT c.issued_at FROM private.stock_history_frontier_receipts r
   JOIN private.stock_history_frontier_challenges c ON c.id=r.challenge_id
   WHERE (r.project_origin,r.store_id,r.terminal_id)=(p_project,e.store_id,e.terminal_id::text)
   ORDER BY r.accepted_at DESC,r.challenge_id DESC LIMIT 1
  ) last WHERE e.store_id=p_branch
 )
 SELECT boundary.through FROM prefix CROSS JOIN boundary
 WHERE boundary.through>=prefix.last_movement
  AND private.stock_history_automation_writers_confirmed(p_project,p_branch,boundary.through)
$fn$;
REVOKE ALL ON FUNCTION private.stock_history_automation_audited_through(text,text,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION private.stock_history_automation_audited_page(p_actor text,p_terminal text,p_branch text,p_cutoff text,p_zone text,
 p_after uuid,p_limit integer,p_source_revision text,p_period_start text,p_project text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE h public.stock_history_heads%ROWTYPE;b public.stock_history_baselines%ROWTYPE;
 cutoff numeric:=private.stock_history_ticks(p_cutoff);through_ticks numeric;period_start numeric;period_range jsonb;period_meta jsonb;
 revision text;read_raw text;candidate record;wire jsonb;page_rows jsonb[]:=ARRAY[]::jsonb[];
 last_id uuid;next_id uuid;page_bytes integer:=2;opening numeric;incoming numeric;outgoing numeric;balance numeric;
BEGIN
 PERFORM private.stock_history_authorize_read(p_actor,p_terminal,p_branch,false);
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 500 OR p_zone IS NULL OR length(p_zone) NOT BETWEEN 1 AND 100
   OR length(COALESCE(p_source_revision,''))>512 THEN RAISE EXCEPTION 'STOCK_HISTORY_INVALID_REQUEST';END IF;
 SELECT * INTO h FROM public.stock_history_heads WHERE store_id=p_branch FOR SHARE;
 SELECT * INTO b FROM public.stock_history_baselines WHERE id=h.baseline_id AND store_id=p_branch;
 through_ticks:=private.stock_history_automation_audited_through(p_project,p_branch,statement_timestamp());
 IF p_period_start IS NOT NULL THEN
  period_start:=private.stock_history_ticks(p_period_start);
  period_range:=private.stock_history_calendar_day(to_char(to_timestamp(floor(period_start/10000000)) AT TIME ZONE p_zone,'YYYY-MM-DD'),p_zone);
  IF private.stock_history_ticks(period_range->>'start')<>period_start OR cutoff<period_start
   OR cutoff>=private.stock_history_ticks(period_range->>'endExclusive') THEN RAISE EXCEPTION 'STOCK_HISTORY_PERIOD_INVALID';END IF;
  period_meta:=jsonb_build_object('start',period_range->>'start','endExclusive',period_range->>'endExclusive','through',p_cutoff,
   'fullDay',cutoff=private.stock_history_ticks(period_range->>'endExclusive')-1);
 END IF;
 read_raw:=private.stock_history_cutover_utc(clock_timestamp());
 IF through_ticks IS NULL OR through_ticks>private.stock_history_ticks(read_raw)
  OR cutoff<b.cutoff_ticks OR (period_start IS NOT NULL AND period_start<=b.cutoff_ticks) THEN
  IF p_source_revision IS NOT NULL THEN RAISE EXCEPTION 'STOCK_HISTORY_SOURCE_CHANGED';END IF;
  RETURN NULL;
 END IF;
 IF cutoff>through_ticks THEN
  IF p_source_revision IS NOT NULL THEN RAISE EXCEPTION 'STOCK_HISTORY_SOURCE_CHANGED';END IF;
  RETURN NULL;
 END IF;
 revision:='stock-history-automation.v1:audited:'||encode(sha256(convert_to(jsonb_build_array(
  p_project,p_branch,b.id,b.evidence_hash,h.coverage_generation,h.committed_cursor,p_cutoff,p_period_start,p_zone)::text,'UTF8')),'hex');
 IF p_source_revision IS NOT NULL AND p_source_revision IS DISTINCT FROM revision THEN RAISE EXCEPTION 'STOCK_HISTORY_SOURCE_CHANGED';END IF;
 FOR candidate IN SELECT o.* FROM public.stock_history_openings o WHERE o.store_id=p_branch AND o.baseline_id=b.id
  AND (p_after IS NULL OR o.product_id>p_after) ORDER BY o.product_id LIMIT p_limit+1 LOOP
  IF cardinality(page_rows)>=p_limit THEN next_id:=last_id;EXIT;END IF;
  SELECT candidate.quantity+COALESCE(sum(m.quantity_delta),0),
   candidate.quantity+COALESCE(sum(m.quantity_delta) FILTER(WHERE m.recorded_tick<period_start),0),
   COALESCE(sum(m.quantity_delta) FILTER(WHERE m.recorded_tick>=period_start AND m.quantity_delta>0),0),
   COALESCE(-sum(m.quantity_delta) FILTER(WHERE m.recorded_tick>=period_start AND m.quantity_delta<0),0)
  INTO balance,opening,incoming,outgoing
  FROM (SELECT m.quantity_delta,private.stock_history_ticks(private.stock_history_cutover_utc((
    SELECT max(leg.ingested_at) FROM public.stock_history_movements leg
    WHERE (leg.operation_id,leg.store_id)=(m.operation_id,m.store_id)
     AND leg.ingested_cursor>b.source_cursor AND leg.ingested_cursor<=h.committed_cursor))) recorded_tick
   FROM public.stock_history_movements m WHERE m.store_id=p_branch AND m.product_id=candidate.product_id
    AND m.ingested_cursor>b.source_cursor AND m.ingested_cursor<=h.committed_cursor) m WHERE m.recorded_tick<=cutoff;
  wire:=jsonb_build_object('productId',candidate.product_id,'locationId',p_branch,'name',candidate.product_name,
   'sku',candidate.sku,'barcode',candidate.barcode,'quantity',balance::text,'negative',balance<0);
  IF period_meta IS NOT NULL THEN
   wire:=wire||jsonb_build_object('openingQuantity',opening::text,'inQuantity',incoming::text,'outQuantity',outgoing::text);
  END IF;
  IF length(trunc(abs(balance))::text)>38 OR (period_meta IS NOT NULL AND
   (length(trunc(abs(opening))::text)>38 OR length(trunc(incoming)::text)>38 OR length(trunc(outgoing)::text)>38))
   THEN RAISE EXCEPTION 'STOCK_HISTORY_ROW_OVERSIZED';END IF;
  IF page_bytes+octet_length(convert_to(wire::text,'UTF8'))+1>245760 THEN
   IF cardinality(page_rows)=0 THEN RAISE EXCEPTION 'STOCK_HISTORY_ROW_OVERSIZED';END IF;
   next_id:=last_id;EXIT;
  END IF;
  page_bytes:=page_bytes+octet_length(convert_to(wire::text,'UTF8'))+1;
  page_rows:=array_append(page_rows,wire);last_id:=candidate.product_id;
 END LOOP;
 IF private.stock_history_automation_audited_through(p_project,p_branch,statement_timestamp()) IS DISTINCT FROM through_ticks
 THEN RAISE EXCEPTION 'STOCK_HISTORY_SOURCE_CHANGED';END IF;
 RETURN jsonb_build_object('status','complete','reasons','[]'::jsonb,'pendingCount','0','cutoff',p_cutoff,'timeZone',p_zone,
  'branchId',p_branch,'baselineAt',b.cutoff_at_raw,'readAt',read_raw,'coverageThroughTicks',trunc(through_ticks)::text,'sourceRevision',revision,
  'restatable',true,'rows',to_jsonb(page_rows),'next',next_id,
  'coverage',jsonb_build_object('acceptedLedger','complete','writers','confirmed','balanceGrade','verified','timeGrade','recorded'))
  ||CASE WHEN period_meta IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('period',period_meta) END;
END $fn$;
REVOKE ALL ON FUNCTION private.stock_history_automation_audited_page(text,text,text,text,text,uuid,integer,text,text,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.pos_stock_history_automation_accepted_page(
 p_actor text,p_terminal text,p_project text,p_branch text,p_cutoff text,p_zone text,p_after uuid,
 p_limit integer,p_source_revision text,p_period_start text,p_export boolean
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 page jsonb;
 prefix constant text:='stock-history-automation.v1:';
 quiet_prefix constant text:='stock-history-automation.v1:opening:';
 recorded_prefix constant text:='stock-history-recorded.v1:';
 revision text;
 through_ticks numeric;
 opening_at text;
 opening_check boolean;
 period_start numeric;
 period jsonb;
 quiet_period jsonb;
 quiet_rows jsonb;
 quiet_revision text;
 underlying_revision text;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' OR p_export IS NULL THEN RAISE EXCEPTION 'SYNC_FORBIDDEN' USING ERRCODE='42501'; END IF;
 PERFORM private.stock_history_authorize_read(p_actor,p_terminal,p_branch,p_export);
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 500 OR length(COALESCE(p_source_revision,''))>512
 THEN RAISE EXCEPTION 'STOCK_HISTORY_INVALID_REQUEST'; END IF;
 opening_check:=COALESCE(starts_with(p_source_revision,quiet_prefix),false);
 IF p_source_revision IS NULL OR opening_check THEN
  SELECT b.cutoff_at_raw INTO opening_at FROM private.stock_history_location_automation a
  JOIN public.stock_history_baselines b ON (b.id,b.store_id)=(a.baseline_id,a.store_id)
  WHERE (a.store_id,a.project_origin)=(p_branch,p_project) AND b.verification_state='verified'
   AND a.verified_accepted_through_ticks>=private.stock_history_ticks(p_cutoff) AND private.stock_history_ticks(p_cutoff)>=b.cutoff_ticks;
  IF FOUND AND p_period_start IS NOT NULL THEN
   period_start:=private.stock_history_ticks(p_period_start);
   period:=private.stock_history_calendar_day(to_char(to_timestamp(floor(period_start/10000000)) AT TIME ZONE p_zone,'YYYY-MM-DD'),p_zone);
   IF private.stock_history_ticks(period->>'start')<>period_start OR private.stock_history_ticks(p_cutoff)<period_start
    OR private.stock_history_ticks(p_cutoff)>=private.stock_history_ticks(period->>'endExclusive')
   THEN RAISE EXCEPTION 'STOCK_HISTORY_PERIOD_INVALID'; END IF;
   IF period_start>private.stock_history_ticks(opening_at) THEN
    quiet_period:=jsonb_build_object('start',period->>'start','endExclusive',period->>'endExclusive','through',p_cutoff,
     'fullDay',private.stock_history_ticks(p_cutoff)=private.stock_history_ticks(period->>'endExclusive')-1);
   END IF;
  END IF;
  IF opening_at IS NOT NULL AND (p_period_start IS NULL OR quiet_period IS NOT NULL) THEN
   through_ticks:=private.stock_history_automation_quiet_through(p_project,p_branch,statement_timestamp());
   IF through_ticks>=private.stock_history_ticks(p_cutoff) THEN
    page:=public.pos_stock_history_page(p_actor,p_terminal,p_branch,opening_at,p_zone,p_after,CASE WHEN quiet_period IS NULL THEN p_limit ELSE least(p_limit,100) END,NULL,p_export,NULL);
    underlying_revision:=page->>'sourceRevision';
    IF page->>'status'='complete' AND underlying_revision IS NOT NULL
     AND private.stock_history_automation_quiet_through(p_project,p_branch,statement_timestamp()) IS NOT DISTINCT FROM through_ticks THEN
     quiet_revision:=quiet_prefix||encode(sha256(convert_to(jsonb_build_array(underlying_revision,p_cutoff,p_period_start,p_zone)::text,'UTF8')),'hex');
     IF opening_check AND p_source_revision IS DISTINCT FROM quiet_revision THEN RAISE EXCEPTION 'STOCK_HISTORY_SOURCE_CHANGED'; END IF;
     IF quiet_period IS NOT NULL THEN
      SELECT COALESCE(jsonb_agg(row_data||jsonb_build_object('openingQuantity',row_data->>'quantity','inQuantity','0','outQuantity','0')
        ORDER BY position),'[]'::jsonb) INTO quiet_rows FROM jsonb_array_elements(page->'rows') WITH ORDINALITY r(row_data,position);
      page:=page||jsonb_build_object('rows',quiet_rows,'period',quiet_period);
     END IF;
     RETURN page||jsonb_build_object('cutoff',p_cutoff,'coverageThroughTicks',trunc(through_ticks)::text,
      'sourceRevision',quiet_revision,
      'coverage',jsonb_build_object('acceptedLedger','complete','writers','confirmed','timeGrade','recorded','balanceGrade','verified'));
    END IF;
   END IF;
  END IF;
 END IF;
 IF opening_check THEN RAISE EXCEPTION 'STOCK_HISTORY_SOURCE_CHANGED'; END IF;
 IF (p_source_revision IS NULL OR starts_with(p_source_revision,prefix||'audited:')) AND EXISTS(
  SELECT FROM private.stock_history_location_automation a WHERE (a.store_id,a.project_origin)=(p_branch,p_project)
   AND a.verified_accepted_through_ticks>=private.stock_history_ticks(p_cutoff)
 ) THEN
  page:=private.stock_history_automation_audited_page(p_actor,p_terminal,p_branch,p_cutoff,p_zone,
   p_after,p_limit,p_source_revision,p_period_start,p_project);
  IF page IS NOT NULL THEN RETURN page; END IF;
 END IF;
 IF starts_with(p_source_revision,prefix||'audited:') THEN RAISE EXCEPTION 'STOCK_HISTORY_SOURCE_CHANGED';END IF;
 IF p_source_revision IS NOT NULL THEN
  IF NOT starts_with(p_source_revision,prefix) THEN RAISE EXCEPTION 'STOCK_HISTORY_SOURCE_CHANGED'; END IF;
  revision:=recorded_prefix||substr(p_source_revision,length(prefix)+1);
 END IF;
 IF NOT EXISTS(SELECT 1 FROM private.stock_history_location_automation a WHERE (a.store_id,a.project_origin)=(p_branch,p_project)
    AND a.verified_accepted_through_ticks>=private.stock_history_ticks(p_cutoff))
 THEN
  IF revision IS NOT NULL THEN RAISE EXCEPTION 'STOCK_HISTORY_SOURCE_CHANGED'; END IF;
  RETURN NULL;
 END IF;
 page:=public.pos_stock_history_recorded_page(p_actor,p_terminal,p_branch,p_cutoff,p_zone,p_after,p_limit,revision,p_period_start);
 through_ticks:=(page->>'coverageThroughTicks')::numeric;
 IF through_ticks IS NULL OR NOT COALESCE(starts_with(page->>'sourceRevision',recorded_prefix),false)
  OR page->'coverage'->>'acceptedLedger' IS DISTINCT FROM 'complete'
  OR page->'coverage'->>'timeGrade' IS DISTINCT FROM 'recorded'
  OR page->'reasons' IS DISTINCT FROM '["WRITER_COVERAGE_UNKNOWN"]'::jsonb
  OR NOT private.stock_history_automation_writers_confirmed(p_project,p_branch,through_ticks)
 THEN
  IF revision IS NOT NULL THEN RAISE EXCEPTION 'STOCK_HISTORY_SOURCE_CHANGED'; END IF;
  RETURN NULL;
 END IF;
 RETURN page||jsonb_build_object('status','complete','reasons','[]'::jsonb,'pendingCount','0',
  'coverageThroughTicks',trunc(through_ticks)::text,
  'sourceRevision',prefix||substr(page->>'sourceRevision',length(recorded_prefix)+1),
  'coverage',jsonb_build_object('acceptedLedger','complete','writers','confirmed','timeGrade','recorded','balanceGrade','verified'));
END $fn$;
REVOKE ALL ON FUNCTION public.pos_stock_history_automation_accepted_page(text,text,text,text,text,text,uuid,integer,text,text,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pos_stock_history_automation_accepted_page(text,text,text,text,text,text,uuid,integer,text,text,boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.pos_stock_history_automation_tick(p_project text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 location text;
 opening_id uuid;
 opening_verified boolean;
 accepted numeric;
 accepted_verified numeric;
 verified numeric;
 capture jsonb;
 reasons jsonb;
 statuses jsonb:='[]'::jsonb;
 started timestamptz:=clock_timestamp();
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'SYNC_FORBIDDEN' USING ERRCODE='42501'; END IF;
 IF p_project IS NULL OR p_project COLLATE "C" !~ '^https://[a-z0-9.-]+(?::[0-9]{1,5})?$'
   OR current_setting('transaction_isolation')<>'read committed'
 THEN RAISE EXCEPTION 'STOCK_AUTOMATION_SCOPE_INVALID'; END IF;
 IF NOT pg_try_advisory_xact_lock(hashtextextended('stock-history-location-automation',0))
 THEN RETURN jsonb_build_object('locations',statuses,'busy',true); END IF;
 IF EXISTS(SELECT 1 FROM private.stock_history_location_automation a WHERE a.project_origin<>p_project)
 THEN RAISE EXCEPTION 'STOCK_AUTOMATION_SCOPE_INVALID'; END IF;

 -- Unseen active locations come first, then older checks. There is no named
 -- location or till requirement. Each location's exception rolls back only
 -- that location's attempt.
 FOR location IN
  SELECT s.id FROM public.stores s LEFT JOIN private.stock_history_location_automation a ON a.store_id=s.id
  WHERE s.is_active IS TRUE AND s.archived_at IS NULL AND s.deleted_at IS NULL
   AND (a.checked_at IS NULL OR a.checked_at<=started-interval '1 minute')
  ORDER BY a.checked_at NULLS FIRST,s.id COLLATE "C" LIMIT 4
 LOOP
  EXIT WHEN clock_timestamp()>=started+interval '3 seconds';
  opening_id:=NULL; accepted:=NULL; accepted_verified:=NULL; verified:=NULL; reasons:='[]'::jsonb;
  BEGIN
   opening_id:=private.stock_history_automatic_observation(p_project,location);
   SELECT b.verification_state='verified' INTO opening_verified FROM public.stock_history_baselines b WHERE b.id=opening_id;
   IF opening_id IS NULL THEN reasons:=reasons||'"OPENING_EVIDENCE_REQUIRED"'::jsonb;
   ELSIF opening_verified IS NOT TRUE THEN reasons:=reasons||'"NO_VERIFIED_OPENING"'::jsonb;
   ELSE
    capture:=private.stock_history_audited_capture_state(location,opening_id,false);
    IF capture->>'unvalidatedEffects'<>'0' THEN reasons:=reasons||'"UNVALIDATED_STOCK_EFFECTS"'::jsonb; END IF;
    IF capture->>'captureGaps'<>'0' THEN reasons:=reasons||'"CAPTURE_GAPS"'::jsonb; END IF;
    SELECT h.coverage_through_ticks INTO verified FROM public.stock_history_heads h
    WHERE (h.store_id,h.baseline_id)=(location,opening_id) AND h.coverage_state='complete'
     AND private.stock_history_opening_capture_ready()
     AND capture->>'unvalidatedEffects'='0' AND capture->>'captureGaps'='0';
    IF verified IS NULL THEN
     accepted:=COALESCE(private.stock_history_audited_recorded_through(location),private.stock_history_recorded_through(location));
     accepted_verified:=private.stock_history_automation_audited_through(p_project,location,started);
     IF accepted_verified IS NULL THEN
      IF private.stock_history_audited_cutoff(location,opening_id) IS NULL AND accepted IS NOT NULL
       AND private.stock_history_automation_writers_confirmed(p_project,location,accepted)
      THEN accepted_verified:=accepted;
      ELSE reasons:=reasons||'"WRITER_COVERAGE_UNKNOWN"'::jsonb; END IF;
     END IF;
    ELSE
     accepted_verified:=private.stock_history_automation_quiet_through(p_project,location,started);
    END IF;
   END IF;
  EXCEPTION
   WHEN lock_not_available OR serialization_failure THEN
    opening_id:=NULL; accepted:=NULL; accepted_verified:=NULL; verified:=NULL; reasons:='["STOCK_AUTOMATION_RETRY"]'::jsonb;
   WHEN OTHERS THEN
    opening_id:=NULL; accepted:=NULL; accepted_verified:=NULL; verified:=NULL; reasons:='["STOCK_AUTOMATION_CHECK_FAILED"]'::jsonb;
  END;
  INSERT INTO private.stock_history_location_automation AS current
   (store_id,project_origin,checked_at,baseline_id,accepted_through_ticks,verified_accepted_through_ticks,verified_through_ticks,reasons)
  VALUES(location,p_project,started,opening_id,accepted,accepted_verified,verified,reasons)
  ON CONFLICT(store_id) DO UPDATE SET checked_at=excluded.checked_at,
   baseline_id=COALESCE(excluded.baseline_id,current.baseline_id),
   accepted_through_ticks=excluded.accepted_through_ticks,verified_accepted_through_ticks=excluded.verified_accepted_through_ticks,
   verified_through_ticks=COALESCE(excluded.verified_through_ticks,current.verified_through_ticks),reasons=excluded.reasons;
  statuses:=statuses||jsonb_build_array(jsonb_build_object('branchId',location,'reasons',reasons));
 END LOOP;
 RETURN jsonb_build_object('locations',statuses,'busy',false);
END $fn$;
REVOKE ALL ON FUNCTION public.pos_stock_history_automation_tick(text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pos_stock_history_automation_tick(text) TO service_role;
