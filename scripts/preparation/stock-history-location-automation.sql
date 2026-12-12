-- Schema only. The Beta Worker runs the bounded reporting job after configuration.
-- No scheduler, first-stocktake approval or inventory write is installed here.
DO $dependencies$
BEGIN
 IF to_regprocedure('private.stock_history_opening_candidate(text)') IS NULL
  OR to_regprocedure('private.stock_history_recorded_through(text)') IS NULL
  OR to_regprocedure('public.pos_stock_history_recorded_page(text,text,text,text,text,uuid,integer,text,text)') IS NULL
  OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='private.stock_history_cutover_scope'::regclass
    AND attname='retired_at' AND NOT attisdropped)
 THEN RAISE EXCEPTION 'STOCK_AUTOMATION_DEPENDENCY_REQUIRED'; END IF;
END $dependencies$;
CREATE TABLE IF NOT EXISTS private.stock_history_location_automation (
 store_id text PRIMARY KEY,
 project_origin text NOT NULL,
 checked_at timestamptz NOT NULL,
 baseline_id uuid REFERENCES public.stock_history_baselines(id),
 accepted_through_ticks numeric(20,0),
 verified_accepted_through_ticks numeric(20,0),
 verified_through_ticks numeric(20,0),
 reasons jsonb NOT NULL CHECK (jsonb_typeof(reasons)='array')
);
ALTER TABLE private.stock_history_location_automation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.stock_history_location_automation FROM PUBLIC,anon,authenticated,service_role;

-- Use the same observation identity and transaction lock as the manual
-- reporting-only opening. A concurrent authorized stocktake keeps precedence.
CREATE OR REPLACE FUNCTION private.stock_history_automatic_observation(p_project text,p_branch text)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 prior_id uuid;
 opening_id uuid:=left(encode(sha256(convert_to('retail-pos-stock-report-rollout-opening-v1:'||p_branch,'UTF8')),'hex'),32)::uuid;
 candidate jsonb;
 started timestamptz;
 observed timestamptz;
 watermarks jsonb;
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtextextended('stock-report-rollout:'||p_branch,0))
  OR NOT pg_try_advisory_xact_lock(hashtextextended('stock-history-opening-observation:'||opening_id::text,0))
 THEN RAISE EXCEPTION 'STOCK_AUTOMATION_OPENING_BUSY' USING ERRCODE='55P03'; END IF;
 PERFORM 1 FROM private.stock_history_cutover_scope WHERE store_id=p_branch FOR SHARE NOWAIT;
 PERFORM 1 FROM public.stores WHERE id=p_branch AND is_active IS TRUE AND archived_at IS NULL AND deleted_at IS NULL FOR SHARE NOWAIT;
 IF NOT FOUND THEN RETURN NULL; END IF;

 SELECT id INTO prior_id FROM public.stock_history_baselines b
 WHERE b.store_id=p_branch AND b.verification_state='verified' ORDER BY b.cutoff_ticks DESC,b.id DESC LIMIT 1;
 IF FOUND THEN RETURN prior_id; END IF;
 SELECT baseline_id INTO prior_id FROM private.stock_history_opening_publications p
 WHERE p.store_id=p_branch ORDER BY p.observed_at,p.baseline_id LIMIT 1;
 IF FOUND THEN RETURN prior_id; END IF;
 IF EXISTS(SELECT 1 FROM private.stock_history_cutover_leases lease
  WHERE lease.store_id=p_branch AND lease.released_at IS NULL AND lease.expires_at>clock_timestamp())
 THEN RAISE EXCEPTION 'STOCK_AUTOMATION_OPENING_BUSY' USING ERRCODE='55P03'; END IF;

 started:=clock_timestamp();
 candidate:=private.stock_history_opening_candidate(p_branch);
 observed:=clock_timestamp();
 IF observed<started OR jsonb_typeof(candidate->'reasons') IS DISTINCT FROM 'array'
  OR NOT (candidate->'reasons' <@ '["UNVALIDATED_STOCK_EFFECTS","CAPTURE_GAPS"]'::jsonb)
 THEN RETURN NULL; END IF;
 -- Match the candidate against a fresh statement before recording the
 -- observation. Earlier gaps stay attached as provenance, never as proof.
 IF private.stock_history_opening_candidate(p_branch)->>'candidateHash' IS DISTINCT FROM candidate->>'candidateHash'
 THEN RAISE EXCEPTION 'STOCK_AUTOMATION_SOURCE_CHANGED' USING ERRCODE='40001'; END IF;

 watermarks:=jsonb_build_object('version',1,'publication','recorded_system_snapshot','projectOrigin',p_project,
  'writerCoverage','unknown','effectiveOpeningEligible',false,'candidateHash',candidate->>'candidateHash',
  'snapshotHash',candidate->>'snapshotHash','historicalReasons',candidate->'reasons','automatic',true);
 INSERT INTO public.stock_history_baselines(id,store_id,cutoff_at_raw,cutoff_ticks,captured_at_raw,captured_ticks,
  source_cursor,opening_kind,verification_state,expected_pairs,terminal_watermarks,verified_by,evidence_hash)
 VALUES(opening_id,p_branch,private.stock_history_cutover_utc(started),private.stock_history_ticks(private.stock_history_cutover_utc(started)),
  private.stock_history_cutover_utc(observed),private.stock_history_ticks(private.stock_history_cutover_utc(observed)),
  (candidate->'source'->'head'->>'cursor')::bigint,'system_snapshot','unverified',(candidate->>'pairCount')::integer,
  watermarks,NULL,candidate->>'pairsHash');
 INSERT INTO public.stock_history_openings(id,baseline_id,product_id,store_id,quantity,product_name,sku,barcode,owner_store_id)
 SELECT gen_random_uuid(),opening_id,(p->>'id')::uuid,p_branch,(p->>'quantity')::numeric,p->>'name',p->>'sku',p->>'barcode',p->>'owner_store_id'
 FROM jsonb_array_elements(candidate->'pairs') p;
 INSERT INTO private.stock_history_opening_publications(baseline_id,store_id,actor_id,terminal_id,candidate_hash,pairs_hash,
  reason,observation_started_at,observed_at,pair_count,cohort,source_revision)
 VALUES(opening_id,p_branch,'stock-history-automation',NULL,candidate->>'candidateHash',candidate->>'pairsHash',
  'Stock Report rollout',started,observed,(candidate->>'pairCount')::integer,candidate->'cohort',
  candidate->'source'||jsonb_build_object('snapshotHash',candidate->>'snapshotHash'));
 RETURN opening_id;
END $fn$;
REVOKE ALL ON FUNCTION private.stock_history_automatic_observation(text,text) FROM PUBLIC,anon,authenticated,service_role;

-- Join the admitted server prefix with the latest signed receipt from every
-- enrolled physical writer. A pending/newer receipt, a changed roster or an
-- expired challenge leaves the accepted quantities provisional.
CREATE OR REPLACE FUNCTION private.stock_history_automation_writers_confirmed(
 p_project text,p_branch text,p_through numeric
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 WITH location AS MATERIALIZED (
  SELECT s.id,s.parent_id,s.group_id,s.location_type
  FROM public.stores s WHERE s.id=p_branch AND s.is_active IS TRUE AND s.archived_at IS NULL AND s.deleted_at IS NULL
 ), roster AS MATERIALIZED (
  SELECT private.stock_history_opening_claimed_roster(p_branch) members FROM location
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
REVOKE ALL ON FUNCTION private.stock_history_automation_writers_confirmed(text,text,numeric)
 FROM PUBLIC,anon,authenticated,service_role;

-- Quiet locations carry their verified opening forward only while the
-- immutable admission cursor, exact product roster and quantities agree.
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
  SELECT b.*,private.stock_history_capture_state(p_branch,b.id) capture FROM opening b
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
REVOKE ALL ON FUNCTION private.stock_history_automation_quiet_through(text,text,timestamptz)
 FROM PUBLIC,anon,authenticated,service_role;

-- A confirmed accepted-time prefix has its own revision. Do not turn a
-- submitted device timestamp or the effective-time head into that proof.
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
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' OR p_export IS NULL THEN RAISE EXCEPTION 'SYNC_FORBIDDEN' USING ERRCODE='42501'; END IF;
 PERFORM private.stock_history_authorize_read(p_actor,p_terminal,p_branch,p_export);
 opening_check:=COALESCE(starts_with(p_source_revision,quiet_prefix),false);
 IF p_period_start IS NULL AND (p_source_revision IS NULL OR opening_check) THEN
  SELECT b.cutoff_at_raw INTO opening_at FROM private.stock_history_location_automation a
  JOIN public.stock_history_baselines b ON (b.id,b.store_id)=(a.baseline_id,a.store_id)
  WHERE (a.store_id,a.project_origin)=(p_branch,p_project) AND b.verification_state='verified'
   AND a.verified_accepted_through_ticks>=private.stock_history_ticks(p_cutoff) AND private.stock_history_ticks(p_cutoff)>=b.cutoff_ticks;
  IF FOUND THEN
   through_ticks:=private.stock_history_automation_quiet_through(p_project,p_branch,statement_timestamp());
   IF through_ticks>=private.stock_history_ticks(p_cutoff) THEN
    page:=public.pos_stock_history_page(p_actor,p_terminal,p_branch,opening_at,p_zone,p_after,p_limit,
     CASE WHEN opening_check THEN substr(p_source_revision,length(quiet_prefix)+1) END,p_export,NULL);
    IF page->>'status'='complete' AND page->>'sourceRevision' IS NOT NULL
     AND private.stock_history_automation_quiet_through(p_project,p_branch,statement_timestamp()) IS NOT DISTINCT FROM through_ticks
    THEN RETURN page||jsonb_build_object('cutoff',p_cutoff,'coverageThroughTicks',trunc(through_ticks)::text,
     'sourceRevision',quiet_prefix||(page->>'sourceRevision'),
     'coverage',jsonb_build_object('acceptedLedger','complete','writers','confirmed','timeGrade','recorded','balanceGrade','verified')); END IF;
   END IF;
  END IF;
 END IF;
 IF opening_check THEN RAISE EXCEPTION 'STOCK_HISTORY_SOURCE_CHANGED'; END IF;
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
REVOKE ALL ON FUNCTION public.pos_stock_history_automation_accepted_page(text,text,text,text,text,text,uuid,integer,text,text,boolean)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pos_stock_history_automation_accepted_page(text,text,text,text,text,text,uuid,integer,text,text,boolean)
 TO service_role;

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
    capture:=private.stock_history_capture_state(location,opening_id);
    IF capture->>'unvalidatedEffects'<>'0' THEN reasons:=reasons||'"UNVALIDATED_STOCK_EFFECTS"'::jsonb; END IF;
    IF capture->>'captureGaps'<>'0' THEN reasons:=reasons||'"CAPTURE_GAPS"'::jsonb; END IF;
    SELECT h.coverage_through_ticks INTO verified FROM public.stock_history_heads h
    WHERE (h.store_id,h.baseline_id)=(location,opening_id) AND h.coverage_state='complete'
     AND private.stock_history_opening_capture_ready()
     AND capture->>'unvalidatedEffects'='0' AND capture->>'captureGaps'='0';
    IF verified IS NULL THEN
     accepted:=private.stock_history_recorded_through(location);
    IF accepted IS NOT NULL AND private.stock_history_automation_writers_confirmed(p_project,location,accepted)
    THEN accepted_verified:=accepted;
    ELSE reasons:=reasons||'"WRITER_COVERAGE_UNKNOWN"'::jsonb; END IF;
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

CREATE OR REPLACE FUNCTION public.pos_stock_history_automation_status(p_actor text,p_terminal text,p_project text,p_branch text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
 PERFORM private.stock_history_opening_authorize(p_actor,p_terminal,p_branch);
 RETURN (SELECT jsonb_build_object('branchId',p_branch,'checkedAt',private.stock_history_cutover_utc(a.checked_at),
  'openingAt',CASE WHEN b.verification_state='verified' THEN b.cutoff_at_raw ELSE b.captured_at_raw END,
  'openingGrade',CASE WHEN b.verification_state='verified' THEN 'verified' WHEN b.id IS NOT NULL THEN 'recorded' END,
  'acceptedThroughTicks',a.accepted_through_ticks::text,'verifiedAcceptedThroughTicks',a.verified_accepted_through_ticks::text,
  'lastVerifiedThroughTicks',a.verified_through_ticks::text,'reasons',a.reasons)
  FROM private.stock_history_location_automation a
  LEFT JOIN public.stock_history_baselines b ON (b.id,b.store_id)=(a.baseline_id,a.store_id)
  WHERE a.store_id=p_branch AND a.project_origin=p_project);
END $fn$;
REVOKE ALL ON FUNCTION public.pos_stock_history_automation_status(text,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pos_stock_history_automation_status(text,text,text,text) TO service_role;

-- Expose a recorded observation only at its own timestamp. This reader never
-- rolls a quantity forward, upgrades writer coverage or grants export.
CREATE OR REPLACE FUNCTION public.pos_stock_history_automation_observed_page(
 p_actor text,p_terminal text,p_project text,p_branch text,p_cutoff text,p_zone text,p_after uuid,
 p_limit integer,p_source_revision text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 opening public.stock_history_baselines%ROWTYPE;
 revision text;
 snapshot_at text;
 item public.stock_history_openings%ROWTYPE;
 rows jsonb[]:=ARRAY[]::jsonb[];
 last_id uuid;
 cursor_id uuid;
 wire jsonb;
 bytes integer:=32;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'SYNC_FORBIDDEN' USING ERRCODE='42501'; END IF;
 PERFORM private.stock_history_authorize_read(p_actor,p_terminal,p_branch,false);
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'STOCK_HISTORY_INVALID'; END IF;
 SELECT b.* INTO opening FROM private.stock_history_location_automation a
 JOIN private.stock_history_opening_publications p ON p.store_id=a.store_id
 JOIN public.stock_history_baselines b ON (b.id,b.store_id)=(p.baseline_id,p.store_id)
 WHERE (a.store_id,a.project_origin)=(p_branch,p_project) AND b.verification_state='unverified'
 ORDER BY p.observed_at,p.baseline_id LIMIT 1;
 IF NOT FOUND THEN
  IF p_source_revision IS NOT NULL THEN RAISE EXCEPTION 'STOCK_HISTORY_SOURCE_CHANGED'; END IF;
  RETURN NULL;
 END IF;
 snapshot_at:=opening.captured_at_raw;
 revision:='stock-history-automation-observed.v1:'||opening.id::text||':'||opening.evidence_hash;
 IF p_source_revision IS NOT NULL AND p_source_revision IS DISTINCT FROM revision
 THEN RAISE EXCEPTION 'STOCK_HISTORY_SOURCE_CHANGED'; END IF;
 IF p_cutoff IS DISTINCT FROM snapshot_at THEN
  IF p_source_revision IS NOT NULL THEN RAISE EXCEPTION 'STOCK_HISTORY_SOURCE_CHANGED'; END IF;
  RETURN jsonb_build_object('recordedOpeningAt',snapshot_at);
 END IF;
 FOR item IN SELECT o.* FROM public.stock_history_openings o WHERE (o.baseline_id,o.store_id)=(opening.id,p_branch)
   AND (p_after IS NULL OR o.product_id>p_after) ORDER BY o.product_id LIMIT p_limit+1
 LOOP
  IF cardinality(rows)>=p_limit THEN cursor_id:=last_id; EXIT; END IF;
  wire:=jsonb_build_object('productId',item.product_id,'locationId',p_branch,'name',item.product_name,
   'sku',item.sku,'barcode',item.barcode,'quantity',item.quantity::text,'negative',item.quantity<0);
  IF bytes+octet_length(convert_to(wire::text,'UTF8'))>245760 THEN
   IF cardinality(rows)=0 THEN RAISE EXCEPTION 'STOCK_HISTORY_ROW_OVERSIZED'; END IF;
   cursor_id:=last_id; EXIT;
  END IF;
  bytes:=bytes+octet_length(convert_to(wire::text,'UTF8'))+1;
  rows:=array_append(rows,wire); last_id:=item.product_id;
 END LOOP;
 RETURN jsonb_build_object('status','incomplete','reasons','["OPENING_OBSERVED"]'::jsonb,
  'cutoff',snapshot_at,'baselineAt',snapshot_at,'recordedOpeningAt',snapshot_at,
  'readAt',private.stock_history_cutover_utc(clock_timestamp()),'timeZone',p_zone,'branchId',p_branch,
  'sourceRevision',revision,'rows',to_jsonb(rows),'next',cursor_id,
  'coverage',jsonb_build_object('acceptedLedger','incomplete','writers','unknown','timeGrade','recorded','balanceGrade','recorded_opening'));
END $fn$;
REVOKE ALL ON FUNCTION public.pos_stock_history_automation_observed_page(text,text,text,text,text,text,uuid,integer,text)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pos_stock_history_automation_observed_page(text,text,text,text,text,text,uuid,integer,text)
 TO service_role;
