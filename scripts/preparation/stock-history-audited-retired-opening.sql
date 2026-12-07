-- Reviewed companion only. Installing this schema does not authorize a shop,
-- open a pause or change inventory. The migration caller owns the transaction.
CREATE TABLE IF NOT EXISTS private.stock_history_retired_opening_audits(
 stocktake_id uuid PRIMARY KEY,store_id text NOT NULL,project_origin text NOT NULL,
 witness_id uuid NOT NULL,witness_subject text NOT NULL,witness_terminal text NOT NULL,
 retired_terminal_ids uuid[] NOT NULL CHECK(cardinality(retired_terminal_ids) BETWEEN 1 AND 1023),
 known_roster jsonb NOT NULL,active_roster jsonb NOT NULL,writers jsonb NOT NULL,
 reason text NOT NULL CHECK(length(reason) BETWEEN 12 AND 500),
 approved_since timestamptz NOT NULL,approved_until timestamptz NOT NULL,authorized_at timestamptz NOT NULL,
 approval_hash text NOT NULL CHECK(approval_hash~'^[a-f0-9]{64}$')
);
ALTER TABLE private.stock_history_retired_opening_audits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.stock_history_retired_opening_audits FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX IF NOT EXISTS stock_history_retired_opening_audits_branch
 ON private.stock_history_retired_opening_audits(store_id,authorized_at DESC,stocktake_id);

CREATE OR REPLACE FUNCTION private.stock_history_retired_opening_ids(p_known jsonb) RETURNS uuid[]
LANGUAGE sql IMMUTABLE SET search_path='' AS $fn$
 SELECT COALESCE(array_agg((writer->>0)::uuid ORDER BY (writer->>0)::uuid),'{}'::uuid[])
 FROM jsonb_array_elements(p_known) writer WHERE writer->>2='revoked' AND writer->>3 IS NOT NULL
$fn$;
REVOKE ALL ON FUNCTION private.stock_history_retired_opening_ids(jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Preserve the complete ever-claimed roster in the frozen evidence. Only the
-- exact audited lease has a separate set of active fencing participants.
CREATE OR REPLACE FUNCTION private.stock_history_retired_opening_participants(p_branch text,p_id uuid,p_known jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE audit private.stock_history_retired_opening_audits%ROWTYPE;
BEGIN
 SELECT * INTO audit FROM private.stock_history_retired_opening_audits WHERE stocktake_id=p_id;
 IF NOT FOUND THEN RETURN p_known; END IF;
 IF audit.store_id IS DISTINCT FROM p_branch OR p_known IS DISTINCT FROM audit.known_roster
  OR NOT EXISTS(SELECT 1 FROM private.stock_history_cutover_scope g JOIN private.stock_history_cutover_leases l ON l.id=g.active_id
   WHERE g.store_id=p_branch AND g.project_origin=audit.project_origin AND l.id=p_id
    AND g.existing_shop_proof->'auditedRetiredOpening'='true'::jsonb AND l.automatic_rollout_since IS NULL
    AND l.expires_at<=audit.approved_until AND l.released_at IS NULL AND l.expired_write_at IS NULL
    AND g.retired_at IS NULL AND clock_timestamp()<l.expires_at)
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_AUDIT_SCOPE_CHANGED'; END IF;
 RETURN audit.active_roster;
END $fn$;
REVOKE ALL ON FUNCTION private.stock_history_retired_opening_participants(text,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION private.stock_history_retired_opening_candidate(p_branch text,p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE candidate jsonb;
BEGIN
 candidate:=private.stock_history_opening_candidate(p_branch);
 IF EXISTS(SELECT 1 FROM private.stock_history_retired_opening_audits WHERE stocktake_id=p_id) THEN
  PERFORM private.stock_history_retired_opening_participants(p_branch,p_id,candidate->'cohort');
  -- Keep pre-existing source gaps in the sealed candidate and revision. They
  -- cannot supply prior history, but they do not invalidate a current count.
  IF candidate->'reasons' <@ '["UNVALIDATED_STOCK_EFFECTS","CAPTURE_GAPS"]'::jsonb THEN
   candidate:=jsonb_set(candidate,'{ready}','true'::jsonb);
  END IF;
 END IF;
 RETURN candidate;
END $fn$;
REVOKE ALL ON FUNCTION private.stock_history_retired_opening_candidate(text,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Account for every exact active and retired registration. Never delete a row,
-- relabel old work, manufacture an upload, or change the full historical roster.
CREATE OR REPLACE FUNCTION public.pos_stock_history_authorize_retired_opening(
 p_subject text,p_terminal text,p_project text,p_branch text,p_id uuid,p_retired uuid[],p_reason text,
 p_writers jsonb,p_since timestamptz,p_until timestamptz
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE actor uuid;shop public.stores%ROWTYPE;gate private.stock_history_cutover_scope%ROWTYPE;
 prior public.stock_history_baselines%ROWTYPE;audit private.stock_history_retired_opening_audits%ROWTYPE;
 lease private.stock_history_cutover_leases%ROWTYPE;known jsonb;participants jsonb;retired uuid[];
 writers jsonb;now_at timestamptz;approved_hash text;rel text;reason_text text:=btrim(p_reason);
BEGIN
 IF p_project IS DISTINCT FROM 'https://irjkmhgrjgcaoixcixut.supabase.co'
  THEN RAISE EXCEPTION 'STOCK_CUTOVER_SCOPE_UNCONFIRMED' USING ERRCODE='42501'; END IF;
 actor:=private.stock_history_stocktake_authorize(p_subject,p_terminal,p_branch);
 IF p_id IS NULL OR current_setting('transaction_isolation')<>'read committed'
  THEN RAISE EXCEPTION 'STOCK_CUTOVER_AUDIT_INVALID'; END IF;
 IF NOT pg_try_advisory_xact_lock(hashtextextended('stock-history-existing-shop-enrollment',0))
  THEN RAISE EXCEPTION 'STOCK_CUTOVER_ENROLLMENT_BUSY'; END IF;
 SELECT * INTO gate FROM private.stock_history_cutover_scope WHERE store_id=p_branch FOR UPDATE NOWAIT;
 SELECT * INTO prior FROM public.stock_history_baselines WHERE store_id=p_branch AND verification_state='verified'
  ORDER BY cutoff_ticks,id LIMIT 1;
 IF FOUND THEN
  RETURN jsonb_build_object('branchId',p_branch,'state','already_verified','baselineId',prior.id,
   'stocktakeId',prior.id,'cutoff',prior.cutoff_at_raw);
 END IF;
 IF p_retired IS NULL OR cardinality(p_retired) NOT BETWEEN 1 AND 1023 OR array_ndims(p_retired)<>1
  OR array_position(p_retired,NULL) IS NOT NULL OR reason_text IS NULL OR length(reason_text) NOT BETWEEN 12 AND 500
  OR reason_text~'[[:cntrl:]]' OR p_since IS NULL OR p_until IS NULL OR NOT isfinite(p_since) OR NOT isfinite(p_until)
  OR p_until-p_since NOT BETWEEN interval '5 minutes' AND interval '24 hours'
  OR jsonb_typeof(p_writers) IS DISTINCT FROM 'array'
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_AUDIT_INVALID'; END IF;
 IF jsonb_array_length(p_writers) NOT BETWEEN 1 AND 16 OR EXISTS(
  SELECT 1 FROM jsonb_array_elements(p_writers) w WHERE CASE WHEN jsonb_typeof(w)='object' THEN
   (SELECT count(*) FROM jsonb_object_keys(w))<>2 OR EXISTS(SELECT 1 FROM (VALUES('terminalId'),('databaseId')) field(name)
    WHERE jsonb_typeof(w->name) IS DISTINCT FROM 'string' OR w->>name!~'^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$')
   ELSE true END)
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_AUDIT_INVALID'; END IF;
 SELECT jsonb_agg(w ORDER BY (w->>'terminalId') COLLATE "C") INTO writers FROM jsonb_array_elements(p_writers) w;
 SELECT array_agg(id ORDER BY id) INTO retired FROM unnest(p_retired) id;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(writers) w GROUP BY w->>'terminalId' HAVING count(*)>1)
  OR EXISTS(SELECT 1 FROM jsonb_array_elements(writers) w GROUP BY w->>'databaseId' HAVING count(*)>1)
  OR cardinality(retired)<>(SELECT count(DISTINCT id) FROM unnest(retired) id)
  OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(writers) w WHERE w->>'terminalId'=p_terminal)
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_AUDIT_INVALID'; END IF;
 SELECT * INTO audit FROM private.stock_history_retired_opening_audits WHERE stocktake_id=p_id;
 IF FOUND THEN
  IF ROW(audit.store_id,audit.project_origin,audit.witness_id,audit.witness_subject,audit.witness_terminal,
    audit.retired_terminal_ids,audit.reason,audit.writers,audit.approved_since,audit.approved_until)
   IS DISTINCT FROM ROW(p_branch,p_project,actor,p_subject,p_terminal,retired,reason_text,writers,p_since,p_until)
  THEN RAISE EXCEPTION 'STOCK_CUTOVER_REPLAY_CONFLICT'; END IF;
  IF gate.active_id IS DISTINCT FROM p_id OR NOT EXISTS(SELECT 1 FROM private.stock_history_cutover_leases
    WHERE id=p_id AND store_id=p_branch AND released_at IS NULL AND expired_write_at IS NULL AND clock_timestamp()<expires_at)
  THEN RAISE EXCEPTION 'STOCK_CUTOVER_LEASE_CLOSED'; END IF;
  RETURN public.pos_stock_history_prepare_stocktake_pause(p_subject,p_terminal,p_project,p_branch,p_id);
 END IF;
 -- Same verified writer-table fence and trigger ownership as existing-shop
 -- enrollment. Keep the committed roster stable through lease creation.
 LOCK TABLE public.products,public.terminal_tokens,public.stores,public.stock_transfers,public.stock_transfer_items
  IN ACCESS EXCLUSIVE MODE NOWAIT;
 PERFORM private.stock_history_stocktake_authorize(p_subject,p_terminal,p_branch);
 now_at:=clock_timestamp();
 IF now_at<p_since OR now_at+interval '5 minutes'>p_until
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_WINDOW_CLOSED'; END IF;
 IF EXISTS(SELECT 1 FROM public.stock_history_baselines WHERE store_id=p_branch AND verification_state='verified')
  OR EXISTS(SELECT 1 FROM private.stock_history_cutover_publications WHERE store_id=p_branch)
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_ALREADY_PUBLISHED'; END IF;
 SELECT * INTO shop FROM public.stores WHERE id=p_branch AND parent_id IS NULL AND private_catalogue IS TRUE
  AND is_active IS TRUE AND archived_at IS NULL AND group_id IS NOT NULL AND code IS NOT NULL;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM public.stores WHERE parent_id=p_branch)
  OR NOT private.stock_history_opening_capture_ready() OR NOT private.stock_history_cutover_stock_keys_ready(p_branch)
  OR EXISTS(SELECT 1 FROM public.terminal_tokens WHERE location_id=p_branch AND management_sync_enabled IS TRUE)
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_ROSTER_UNCONFIRMED'; END IF;
 known:=private.stock_history_opening_claimed_roster(p_branch);
 SELECT jsonb_agg(w ORDER BY (w->>0) COLLATE "C") INTO participants FROM jsonb_array_elements(known) w
  WHERE w->>1='pc' AND w->>2 IN('active','used') AND w->>3 IS NULL;
 IF jsonb_array_length(known)>1024 OR retired IS DISTINCT FROM private.stock_history_retired_opening_ids(known)
  OR jsonb_array_length(known) IS DISTINCT FROM cardinality(retired)+COALESCE(jsonb_array_length(participants),0)
  OR (SELECT jsonb_agg(w->0 ORDER BY (w->>0) COLLATE "C") FROM jsonb_array_elements(participants) w)
    IS DISTINCT FROM (SELECT jsonb_agg(w->'terminalId' ORDER BY (w->>'terminalId') COLLATE "C") FROM jsonb_array_elements(writers) w)
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_ROSTER_UNCONFIRMED'; END IF;
 IF gate.store_id IS NOT NULL THEN
  IF gate.retired_at IS NOT NULL OR gate.project_origin IS DISTINCT FROM p_project
   OR gate.existing_shop_proof->'auditedRetiredOpening' IS DISTINCT FROM 'true'::jsonb
   OR gate.existing_shop_proof->'writers' IS DISTINCT FROM writers
  THEN RAISE EXCEPTION 'STOCK_CUTOVER_ENROLLMENT_CONFLICT'; END IF;
  IF EXISTS(SELECT 1 FROM private.stock_history_cutover_leases WHERE id=gate.active_id
    AND released_at IS NULL AND expired_write_at IS NULL AND clock_timestamp()<expires_at)
  THEN RAISE EXCEPTION 'STOCK_CUTOVER_BUSY'; END IF;
  IF EXISTS(SELECT 1 FROM private.stock_history_retired_opening_audits previous
   WHERE previous.store_id=p_branch AND previous.project_origin=p_project AND previous.approved_since>=p_since)
  THEN RAISE EXCEPTION 'STOCK_CUTOVER_WINDOW_REAPPROVAL_REQUIRED'; END IF;
 ELSE
  IF EXISTS(SELECT 1 FROM private.stock_history_cutover_scope WHERE retired_at IS NULL AND existing_shop_proof IS NOT NULL)
  THEN RAISE EXCEPTION 'STOCK_CUTOVER_ENROLLMENT_CONFLICT'; END IF;
  INSERT INTO private.stock_history_cutover_scope(store_id,project_origin,cluster_id,marker,existing_shop_proof)
   VALUES(p_branch,p_project,shop.group_id,shop.code,(writers->0)||jsonb_build_object('writers',writers,'auditedRetiredOpening',true));
  INSERT INTO private.stock_history_cutover_enrollment(store_id,terminal_id,database_id)
   SELECT p_branch,(w->>'terminalId')::uuid,(w->>'databaseId')::uuid FROM jsonb_array_elements(writers) w;
  FOREACH rel IN ARRAY ARRAY['products','terminal_tokens','stores','stock_transfers','stock_transfer_items'] LOOP
   EXECUTE format('CREATE TRIGGER stock_history_cutover_existing_shop_rows BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION private.stock_history_cutover_guard(%L,%L)',rel,p_branch,shop.group_id);
   EXECUTE format('CREATE TRIGGER stock_history_cutover_existing_shop_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION private.stock_history_cutover_guard(%L,%L)',rel,p_branch,shop.group_id);
   EXECUTE format('ALTER TABLE public.%I ENABLE ALWAYS TRIGGER stock_history_cutover_existing_shop_rows',rel);
   EXECUTE format('ALTER TABLE public.%I ENABLE ALWAYS TRIGGER stock_history_cutover_existing_shop_truncate',rel);
  END LOOP;
 END IF;
 IF EXISTS(SELECT 1 FROM private.stock_history_stocktakes WHERE id=p_id)
  OR EXISTS(SELECT 1 FROM private.stock_history_cutover_leases WHERE id=p_id)
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_REPLAY_CONFLICT'; END IF;
 approved_hash:=encode(sha256(convert_to(jsonb_build_array('audited-retired-stock-opening.v1',p_project,p_branch,
  p_id,retired,known,writers,actor,p_subject,p_terminal,reason_text,extract(epoch FROM p_since),extract(epoch FROM p_until))::text,'UTF8')),'hex');
 INSERT INTO private.stock_history_retired_opening_audits VALUES(p_id,p_branch,p_project,actor,p_subject,p_terminal,
  retired,known,participants,writers,reason_text,p_since,p_until,now_at,approved_hash);
 INSERT INTO private.stock_history_cutover_leases(id,store_id,witness_id,witness_subject,witness_terminal,issued_at,expires_at)
  VALUES(p_id,p_branch,actor,p_subject,p_terminal,now_at,now_at+interval '5 minutes') RETURNING * INTO lease;
 UPDATE private.stock_history_cutover_scope SET active_id=p_id,gate_revision=gate_revision+1 WHERE store_id=p_branch;
 PERFORM private.stock_history_cutover_roster(p_branch);
 RETURN public.pos_stock_history_prepare_stocktake_pause(p_subject,p_terminal,p_project,p_branch,p_id);
END $fn$;
REVOKE ALL ON FUNCTION public.pos_stock_history_authorize_retired_opening(text,text,text,text,uuid,uuid[],text,jsonb,timestamptz,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pos_stock_history_authorize_retired_opening(text,text,text,text,uuid,uuid[],text,jsonb,timestamptz,timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.pos_stock_history_retired_opening_scope(
 p_subject text,p_terminal text,p_project text,p_branch text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE audit private.stock_history_retired_opening_audits%ROWTYPE;
 lease private.stock_history_cutover_leases%ROWTYPE;opened private.stock_history_stocktakes%ROWTYPE;
 baseline public.stock_history_baselines%ROWTYPE;result jsonb;can_act boolean;can_count boolean;
 retired uuid[];fence_generation text;
BEGIN
 PERFORM private.stock_history_opening_authorize(p_subject,p_terminal,p_branch);
 IF p_project IS DISTINCT FROM 'https://irjkmhgrjgcaoixcixut.supabase.co'
 THEN RETURN jsonb_build_object('branchId',p_branch,'retiredTerminalIds','[]'::jsonb,'state','not_available'); END IF;
 retired:=private.stock_history_retired_opening_ids(private.stock_history_opening_claimed_roster(p_branch));
 result:=jsonb_build_object('branchId',p_branch,'retiredTerminalIds',retired);
 SELECT * INTO baseline FROM public.stock_history_baselines WHERE store_id=p_branch AND verification_state='verified'
  ORDER BY cutoff_ticks,id LIMIT 1;
 IF FOUND THEN
  SELECT c->>'fenceGeneration' INTO fence_generation FROM private.stock_history_cutover_publications p
   CROSS JOIN LATERAL jsonb_array_elements(p.confirm_claims) c
   WHERE p.baseline_id=baseline.id AND p.project_origin=p_project AND c->>'terminalId'=p_terminal;
  RETURN jsonb_build_object('branchId',p_branch,'retiredTerminalIds','[]'::jsonb,'state','already_verified','baselineId',baseline.id,'stocktakeId',baseline.id,
   'cutoff',baseline.cutoff_at_raw)||jsonb_strip_nulls(jsonb_build_object('fenceGeneration',fence_generation));
 END IF;
 SELECT * INTO audit FROM private.stock_history_retired_opening_audits
 WHERE store_id=p_branch AND project_origin=p_project ORDER BY authorized_at DESC,stocktake_id DESC LIMIT 1;
 IF NOT FOUND THEN
  RETURN result||jsonb_build_object('state',CASE WHEN cardinality(retired)>0 THEN 'needs_review' ELSE 'not_available' END);
 END IF;
 SELECT * INTO lease FROM private.stock_history_cutover_leases WHERE id=audit.stocktake_id AND store_id=p_branch;
 can_act:=p_terminal IS NOT NULL AND EXISTS(SELECT 1 FROM private.stock_history_cutover_enrollment WHERE store_id=p_branch AND terminal_id::text=p_terminal);
 can_count:=can_act AND p_subject=audit.witness_subject AND p_terminal=audit.witness_terminal;
 result:=result||jsonb_build_object('stocktakeId',audit.stocktake_id,'retiredTerminalIds',audit.retired_terminal_ids,
  'retiredApprovalHash',audit.approval_hash,'retiredReason',audit.reason,
  'leaseExpiresAt',private.stock_history_cutover_utc(lease.expires_at));
 IF lease.id IS NULL OR lease.released_at IS NOT NULL OR lease.expired_write_at IS NOT NULL OR clock_timestamp()>=lease.expires_at THEN
  RETURN jsonb_build_object('branchId',p_branch,'retiredTerminalIds',audit.retired_terminal_ids,
   'state','lease_ended','stocktakeId',audit.stocktake_id,
   'previousApprovalSince',private.stock_history_cutover_utc(audit.approved_since));
 END IF;
 PERFORM private.stock_history_retired_opening_participants(p_branch,audit.stocktake_id,private.stock_history_opening_claimed_roster(p_branch));
 IF lease.armed_at IS NULL THEN
  RETURN result||jsonb_build_object('state','draining','canCount',can_count,'canReview',false);
 END IF;
 SELECT * INTO opened FROM private.stock_history_stocktakes WHERE id=audit.stocktake_id;
 IF opened.id IS NULL THEN RAISE EXCEPTION 'STOCK_CUTOVER_STOCKTAKE_REQUIRED'; END IF;
 IF EXISTS(SELECT 1 FROM private.stock_history_stocktake_counts WHERE stocktake_id=audit.stocktake_id) THEN
  RETURN result||jsonb_build_object('state','awaiting_review','canCount',false,'canReview',can_act AND p_subject<>audit.witness_subject);
 END IF;
 RETURN result||jsonb_build_object('state','counting','canCount',can_count,'canReview',false)||
  CASE WHEN can_count THEN jsonb_build_object('rosterHash',opened.roster_hash,'cutoff',lease.cutoff_at,
   'roster',private.stock_history_stocktake_pairs(opened.candidate)) ELSE '{}'::jsonb END;
END $fn$;
REVOKE ALL ON FUNCTION public.pos_stock_history_retired_opening_scope(text,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pos_stock_history_retired_opening_scope(text,text,text,text) TO service_role;

CREATE OR REPLACE FUNCTION private.stock_history_guard_audited_retired_baseline() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE gate private.stock_history_cutover_scope%ROWTYPE;
BEGIN
 IF NEW.verification_state IS DISTINCT FROM 'verified' THEN RETURN NEW; END IF;
 SELECT * INTO gate FROM private.stock_history_cutover_scope WHERE store_id=NEW.store_id
  AND existing_shop_proof->'auditedRetiredOpening'='true'::jsonb FOR UPDATE NOWAIT;
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' OR gate.active_id IS DISTINCT FROM NEW.id OR NEW.opening_kind IS DISTINCT FROM 'physical_count'
  OR EXISTS(SELECT 1 FROM public.stock_history_baselines b WHERE b.store_id=NEW.store_id AND b.verification_state='verified')
  OR NOT EXISTS(SELECT 1 FROM private.stock_history_retired_opening_audits a
   JOIN private.stock_history_cutover_leases l ON l.id=a.stocktake_id AND l.store_id=a.store_id
   JOIN private.stock_history_stocktake_counts c ON c.stocktake_id=l.id AND c.cutoff_at=l.cutoff_at
   JOIN private.stock_history_stocktake_reviews r ON r.stocktake_id=c.stocktake_id AND r.reviewed_evidence_hash=c.evidence_hash
   WHERE a.stocktake_id=NEW.id AND (a.store_id,a.project_origin)=(NEW.store_id,gate.project_origin)
    AND l.armed_at IS NOT NULL AND l.released_at IS NULL AND l.expired_write_at IS NULL AND clock_timestamp()<l.expires_at
    AND r.reviewer_id<>a.witness_id AND r.reviewer_subject<>a.witness_subject AND r.scoped_pc_prefixes_matched
    AND r.reviewer_id::text=NEW.verified_by AND NEW.cutoff_at_raw=l.cutoff_at
    AND NEW.terminal_watermarks->>'retiredApprovalHash'=a.approval_hash)
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_AUDIT_REQUIRED'; END IF;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION private.stock_history_guard_audited_retired_baseline() FROM PUBLIC,anon,authenticated,service_role;
DO $triggers$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='stock_history_retired_opening_audits_immutable'
  AND tgrelid='private.stock_history_retired_opening_audits'::regclass) THEN
  CREATE TRIGGER stock_history_retired_opening_audits_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
   ON private.stock_history_retired_opening_audits FOR EACH STATEMENT EXECUTE FUNCTION private.stock_history_immutable();
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='stock_history_guard_audited_retired_baseline'
  AND tgrelid='public.stock_history_baselines'::regclass) THEN
  CREATE TRIGGER stock_history_guard_audited_retired_baseline BEFORE INSERT OR UPDATE OF verification_state
   ON public.stock_history_baselines FOR EACH ROW EXECUTE FUNCTION private.stock_history_guard_audited_retired_baseline();
  ALTER TABLE public.stock_history_baselines ENABLE ALWAYS TRIGGER stock_history_guard_audited_retired_baseline;
 END IF;
END $triggers$;

-- Modify the smallest exact call sites within previously reviewed functions.
-- A drifted definition stops the schema transaction. The physical transaction
-- continues to own the same guard, roster, count, reviewed proofs and receipt.
DO $reviewed$
DECLARE item record;sig regprocedure;body text;normalized text;old_body text;patched text;definition text;
BEGIN
 FOR item IN SELECT * FROM (VALUES
 ('private.stock_history_cutover_roster(text)','d654fdaaaa1ac4cf091b1930a0f282bd',
  'claimed:=private.stock_history_opening_claimed_roster(p_branch);',
  'claimed:=private.stock_history_retired_opening_participants(p_branch,scope.active_id,private.stock_history_opening_claimed_roster(p_branch));',
  NULL,NULL),
 ('public.pos_stock_history_prepare_stocktake_pause(text,text,text,text,uuid)','ea11942558b6510250d4c2754035422a',
  ' PERFORM private.stock_history_cutover_roster(p_branch);',
  E' IF gate.existing_shop_proof->\'auditedRetiredOpening\'=\'true\'::jsonb AND gate.active_id IS DISTINCT FROM p_id\n THEN RAISE EXCEPTION \'STOCK_CUTOVER_AUDIT_REQUIRED\'; END IF;\n PERFORM private.stock_history_cutover_roster(p_branch);',
  NULL,NULL),
 ('private.stock_history_cutover_proofs(text,text,private.stock_history_cutover_leases,text,timestamptz,jsonb)','f7cbfaa5a421373c28fea422647a5ad1',
  $domain$ARRAY[CASE WHEN x?'inventoryHash' THEN 'stock401-pause-v2' ELSE 'stock401-pause-v1' END,p_phase$domain$,
  $audited$ARRAY[CASE WHEN EXISTS(SELECT 1 FROM private.stock_history_retired_opening_audits a
    WHERE (a.stocktake_id,a.store_id,a.project_origin)=(p_lease.id,p_branch,p_project))
   THEN 'stock401-audited-pause-v1' WHEN x?'inventoryHash' THEN 'stock401-pause-v2' ELSE 'stock401-pause-v1' END,p_phase$audited$,NULL,NULL),
 ('public.pos_stock_history_load_stocktake_lease(text,text,text,text,uuid,uuid,text)','dbdd081a3de51c5326f78c73e804affe',
  '''leaseExpiresAt'',private.stock_history_cutover_utc(lease.expires_at),''state'',state);',
  $marked$'leaseExpiresAt',private.stock_history_cutover_utc(lease.expires_at),'state',state)||
   CASE WHEN EXISTS(SELECT 1 FROM private.stock_history_retired_opening_audits a
      WHERE (a.stocktake_id,a.store_id,a.project_origin)=(lease.id,p_branch,p_project))
     THEN '{"auditedOpening":true}'::jsonb ELSE '{}'::jsonb END;$marked$,NULL,NULL),
 ('public.pos_stock_history_start_stocktake(text,text,text,text,uuid)','1749dc9de733fae90780d273d3e42476',
  'candidate:=private.stock_history_opening_candidate(p_branch);',
  'candidate:=private.stock_history_retired_opening_candidate(p_branch,p_id);',NULL,NULL),
 ('public.pos_stock_history_seal_stocktake(text,text,text,uuid,text,text,jsonb,uuid[])','f5a6c7cd7839e5210eed1165b2103ff6',
  'private.stock_history_opening_candidate(p_branch)',
  'private.stock_history_retired_opening_candidate(p_branch,p_id)',NULL,NULL),
 ('public.pos_stock_history_review_stocktake(text,text,text,uuid,text,uuid[])','2530f51041722f752c1060f577473b1e',
  'cohort:=opened.candidate->''cohort'';',
  'cohort:=private.stock_history_retired_opening_participants(p_branch,p_id,opened.candidate->''cohort'');',
  'AND cohort=private.stock_history_opening_claimed_roster(p_branch)',
  'AND cohort=private.stock_history_retired_opening_participants(p_branch,p_id,private.stock_history_opening_claimed_roster(p_branch))'),
 ('private.pos_stock_history_publish_stocktake(text,text,text,text,uuid,text,jsonb)','287c8131dfd7589d85f3f79138c2e7c2',
  'candidate:=private.stock_history_opening_candidate(p_branch);',
  'candidate:=private.stock_history_retired_opening_candidate(p_branch,p_id);',
  '  INSERT INTO public.stock_history_baselines',
  $bind$  IF EXISTS(SELECT 1 FROM private.stock_history_retired_opening_audits WHERE stocktake_id=p_id) THEN
   SELECT encode(sha256(convert_to(jsonb_build_array(custody,a.approval_hash)::text,'UTF8')),'hex'),
    watermarks||jsonb_build_object('retiredOpeningResolution','forward_only_unverified_prior_history','retiredApprovalHash',a.approval_hash)
    INTO custody,watermarks FROM private.stock_history_retired_opening_audits a WHERE a.stocktake_id=p_id;
   watermarks:=jsonb_set(watermarks,'{custodyHash}',to_jsonb(custody));
  END IF;
  INSERT INTO public.stock_history_baselines$bind$)
 ) checks(routine,reviewed,original1,update1,original2,update2) LOOP
  sig:=to_regprocedure(item.routine);
  IF sig IS NULL AND item.routine LIKE 'private.pos_stock_history_publish_stocktake(%' THEN
   sig:=to_regprocedure(replace(item.routine,'private.','public.'));
  END IF;
  SELECT prosrc,pg_get_functiondef(oid) INTO STRICT body,definition FROM pg_proc WHERE oid=sig;
  normalized:=replace(body,E'\r\n',E'\n');
  old_body:=normalized;
  IF item.update2 IS NOT NULL THEN old_body:=replace(old_body,item.update2,item.original2); END IF;
  old_body:=replace(old_body,item.update1,item.original1);
  IF old_body<>normalized AND md5(old_body)=item.reviewed THEN CONTINUE; END IF;
  IF md5(normalized)<>item.reviewed OR position(item.original1 IN normalized)=0
   OR (item.original2 IS NOT NULL AND position(item.original2 IN normalized)=0)
  THEN RAISE EXCEPTION 'STOCK_CUTOVER_AUDIT_DEPENDENCY_CHANGED: %',item.routine; END IF;
  patched:=replace(normalized,item.original1,item.update1);
  IF item.update2 IS NOT NULL THEN patched:=replace(patched,item.original2,item.update2); END IF;
  EXECUTE replace(definition,body,patched);
 END LOOP;
 IF to_regprocedure('private.pos_stock_history_publish_stocktake(text,text,text,text,uuid,text,jsonb)') IS NULL THEN
  ALTER FUNCTION public.pos_stock_history_publish_stocktake(text,text,text,text,uuid,text,jsonb) SET SCHEMA private;
 END IF;
END $reviewed$;
REVOKE ALL ON FUNCTION private.pos_stock_history_publish_stocktake(text,text,text,text,uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.pos_stock_history_publish_stocktake(p_subject text,p_terminal text,p_project text,p_branch text,
 p_id uuid,p_evidence_hash text,p_proofs jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
 PERFORM private.stock_history_stocktake_authorize(p_subject,p_terminal,p_branch);
 IF EXISTS(SELECT 1 FROM private.stock_history_retired_opening_audits WHERE stocktake_id=p_id)
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_AUDIT_REQUIRED'; END IF;
 RETURN private.pos_stock_history_publish_stocktake(p_subject,p_terminal,p_project,p_branch,p_id,p_evidence_hash,p_proofs);
END $fn$;
REVOKE ALL ON FUNCTION public.pos_stock_history_publish_stocktake(text,text,text,text,uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pos_stock_history_publish_stocktake(text,text,text,text,uuid,text,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.pos_stock_history_publish_retired_opening(p_subject text,p_terminal text,p_project text,p_branch text,
 p_id uuid,p_evidence_hash text,p_proofs jsonb,p_retired_approval_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE reviewer uuid;audit private.stock_history_retired_opening_audits%ROWTYPE;opened jsonb;
BEGIN
 reviewer:=private.stock_history_stocktake_authorize(p_subject,p_terminal,p_branch);
 SELECT * INTO audit FROM private.stock_history_retired_opening_audits WHERE stocktake_id=p_id;
 IF NOT FOUND OR (audit.store_id,audit.project_origin) IS DISTINCT FROM (p_branch,p_project)
  OR audit.approval_hash IS DISTINCT FROM p_retired_approval_hash
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_AUDIT_REQUIRED'; END IF;
 IF reviewer=audit.witness_id OR p_subject=audit.witness_subject
 THEN RAISE EXCEPTION 'STOCKTAKE_INDEPENDENT_REVIEW_REQUIRED' USING ERRCODE='42501'; END IF;
 opened:=private.pos_stock_history_publish_stocktake(p_subject,p_terminal,p_project,p_branch,p_id,p_evidence_hash,p_proofs);
 UPDATE private.stock_history_cutover_leases SET released_at=clock_timestamp()
  WHERE id=p_id AND store_id=p_branch AND released_at IS NULL;
 UPDATE private.stock_history_cutover_scope SET active_id=NULL,gate_revision=gate_revision+1
  WHERE store_id=p_branch AND active_id=p_id;
 RETURN opened;
END $fn$;
REVOKE ALL ON FUNCTION public.pos_stock_history_publish_retired_opening(text,text,text,text,uuid,text,jsonb,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pos_stock_history_publish_retired_opening(text,text,text,text,uuid,text,jsonb,text) TO service_role;

-- Recognize only the immutable, released physical receipt for this same
-- branch, approval and cutoff. A later report or replica must not mistake an
-- unresolved retired receipt for a verified business upload.
CREATE OR REPLACE FUNCTION private.stock_history_audited_cutoff(p_branch text,p_id uuid) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 SELECT l.cutoff_at::timestamptz
 FROM private.stock_history_retired_opening_audits a
 JOIN private.stock_history_cutover_publications r ON (r.baseline_id,r.store_id,r.project_origin)=(a.stocktake_id,a.store_id,a.project_origin)
 JOIN private.stock_history_cutover_leases l ON (l.id,l.store_id)=(a.stocktake_id,a.store_id)
 JOIN public.stock_history_baselines b ON (b.id,b.store_id,b.cutoff_at_raw)=(a.stocktake_id,a.store_id,l.cutoff_at)
 WHERE (a.store_id,a.stocktake_id)=(p_branch,p_id) AND l.released_at IS NOT NULL
  AND l.expired_write_at IS NULL AND r.published_at<l.expires_at
  AND b.verification_state='verified' AND b.opening_kind='physical_count' AND b.evidence_hash=r.custody_hash
  AND b.terminal_watermarks->>'retiredOpeningResolution'='forward_only_unverified_prior_history'
  AND b.terminal_watermarks->>'retiredApprovalHash'=a.approval_hash
$fn$;
REVOKE ALL ON FUNCTION private.stock_history_audited_cutoff(text,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION private.stock_history_audited_capture_state(p_branch text,p_id uuid,p_exact_point boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE cutoff timestamptz;revision jsonb;pending_count bigint;gap_count bigint;
BEGIN
 revision:=private.stock_history_capture_state(p_branch,p_id);
 cutoff:=private.stock_history_audited_cutoff(p_branch,p_id);
 IF cutoff IS NULL THEN RETURN revision; END IF;
 IF p_exact_point THEN
  RETURN revision||jsonb_build_object('unvalidatedEffects','0','captureGaps','0');
 END IF;
 SELECT count(*) INTO pending_count FROM private.stock_history_accepted_effects e
 WHERE e.store_id=p_branch AND e.accepted_at>cutoff AND NOT EXISTS(
  SELECT 1 FROM private.stock_history_effect_coverage c WHERE c.effect_id=e.id AND(c.movement_id IS NOT NULL OR c.baseline_id=p_id));
 SELECT count(*) INTO gap_count FROM private.stock_history_capture_gaps g
 WHERE (g.store_id=p_branch OR g.store_id IS NULL) AND g.accepted_at>cutoff;
 RETURN revision||jsonb_build_object('unvalidatedEffects',pending_count::text,'captureGaps',gap_count::text);
END $fn$;
REVOKE ALL ON FUNCTION private.stock_history_audited_capture_state(text,uuid,boolean) FROM PUBLIC,anon,authenticated,service_role;

-- Stable fallback key identifies only the accepted point and its immutable
-- baseline rows; later work cannot enlarge this manifest's coverage.
CREATE OR REPLACE FUNCTION private.stock_history_audited_opening_replica_key(p_branch text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 SELECT encode(sha256(convert_to(jsonb_build_array('audited-opening-point.v1',b.id,b.store_id,
  b.source_cursor,b.cutoff_ticks,b.evidence_hash,b.expected_pairs)::text,'UTF8')),'hex')
 FROM public.stock_history_heads h JOIN public.stock_history_baselines b ON (b.id,b.store_id)=(h.baseline_id,h.store_id)
 WHERE h.store_id=p_branch AND private.stock_history_audited_cutoff(p_branch,b.id) IS NOT NULL
$fn$;
REVOKE ALL ON FUNCTION private.stock_history_audited_opening_replica_key(text) FROM PUBLIC,anon,authenticated,service_role;

DO $readers$
DECLARE item record;sig regprocedure;body text;patched text;definition text;original text;replacement text;
 exact_point text:='(p_period_start IS NULL AND p_movement_product IS NULL AND cutoff=b.cutoff_ticks AND private.stock_history_audited_cutoff(p_branch,b.id) IS NOT NULL)';
BEGIN
 FOR item IN SELECT * FROM (VALUES
 ('private.stock_history_read_page_core(text,text,text,text,text,uuid,integer,text,boolean,uuid,text,uuid,text,uuid)','history'),
 ('private.stock_history_replica_source(text)','replica_source'),
 ('private.stock_history_build_replica_snapshot(text,text,bigint)','replica_builder'),
 ('private.stock_history_recorded_through(text)','recorded')
 ) targets(routine,kind) LOOP
  sig:=to_regprocedure(item.routine);
  SELECT prosrc,pg_get_functiondef(oid) INTO STRICT body,definition FROM pg_proc WHERE oid=sig;
  patched:=replace(body,E'\r\n',E'\n');
  IF item.kind='history' THEN
   IF position('private.stock_history_audited_capture_state(' IN patched)>0 THEN CONTINUE; END IF;
   original:='EXECUTE ''SELECT private.stock_history_capture_state($1,$2)''';
   IF length(patched)-length(replace(patched,original,''))<>2*length(original)
    OR position('reasons:=reasons||''"BASELINE_PREHISTORY_CHANGED"''::jsonb' IN patched)=0
    OR position('reasons:=reasons||''"INCOMPLETE_MOVEMENTS"''::jsonb' IN patched)=0
    OR position('reasons:=reasons||''"MISSING_OPENING"''::jsonb' IN patched)=0
   THEN RAISE EXCEPTION 'STOCK_CUTOVER_AUDIT_READER_DEPENDENCY_CHANGED'; END IF;
   patched:=replace(patched,original,'EXECUTE ''SELECT private.stock_history_audited_capture_state($1,$2,$3)''');
   patched:=replace(patched,'USING p_branch,b.id;', 'USING p_branch,b.id,'||exact_point||';');
   -- Coverage and late recovery remain hard requirements for all later
   -- reported intervals. The sealed point is still the physical observation.
   original:='THEN reasons:=reasons||''"INCOMPLETE_MOVEMENTS"''::jsonb; END IF;';
   replacement:='THEN IF NOT '||exact_point||' THEN reasons:=reasons||''"INCOMPLETE_MOVEMENTS"''::jsonb; END IF; END IF;';
   patched:=replace(patched,original,replacement);
   original:='THEN reasons:=reasons||''"BASELINE_PREHISTORY_CHANGED"''::jsonb; END IF;';
   replacement:='THEN IF NOT '||exact_point||' THEN reasons:=reasons||''"BASELINE_PREHISTORY_CHANGED"''::jsonb; END IF; END IF;';
   patched:=replace(patched,original,replacement);
   original:='THEN reasons:=reasons||''"MISSING_OPENING"''::jsonb; END IF;';
   replacement:='THEN IF NOT '||exact_point||' THEN reasons:=reasons||''"MISSING_OPENING"''::jsonb; END IF; END IF;';
   patched:=replace(patched,original,replacement);
  ELSIF item.kind='replica_source' THEN
   IF position('private.stock_history_audited_opening_replica_key(' IN patched)>0 THEN CONTINUE; END IF;
   original:='private.stock_history_capture_state(p_branch,b.id)';
   IF position(original IN patched)=0 THEN RAISE EXCEPTION 'STOCK_CUTOVER_AUDIT_REPLICA_DEPENDENCY_CHANGED'; END IF;
   patched:=E'\n SELECT COALESCE(('||replace(patched,original,'private.stock_history_audited_capture_state(p_branch,b.id)')||
     E'),private.stock_history_audited_opening_replica_key(p_branch))\n';
  ELSIF item.kind='replica_builder' THEN
   IF position('private.stock_history_audited_opening_replica_key(' IN patched)>0 THEN CONTINUE; END IF;
   original:=' IF b.expected_pairs>20000';
   IF position(original IN patched)=0 OR position('recorded_through:=private.stock_history_recorded_through(p_branch);' IN patched)=0
   THEN RAISE EXCEPTION 'STOCK_CUTOVER_AUDIT_REPLICA_DEPENDENCY_CHANGED'; END IF;
   patched:=replace(patched,original,$point$
 IF p_key=private.stock_history_audited_opening_replica_key(p_branch) THEN
  h.committed_cursor:=b.source_cursor;
  h.coverage_state:='complete';
  h.coverage_from_ticks:=b.cutoff_ticks;
  h.coverage_through_ticks:=b.cutoff_ticks;
 END IF;
 IF b.expected_pairs>20000$point$);
   patched:=replace(patched,'recorded_through:=private.stock_history_recorded_through(p_branch);',
    'recorded_through:=CASE WHEN p_key IS DISTINCT FROM private.stock_history_audited_opening_replica_key(p_branch)
      THEN private.stock_history_recorded_through(p_branch) END;');
  ELSE
   original:='private.stock_history_capture_state(p_branch,prefix.baseline_id)';
   IF position('private.stock_history_audited_capture_state(' IN patched)>0 THEN CONTINUE; END IF;
   IF length(patched)-length(replace(patched,original,''))<>2*length(original)
   THEN RAISE EXCEPTION 'STOCK_CUTOVER_AUDIT_RECORDED_DEPENDENCY_CHANGED'; END IF;
   patched:=replace(patched,original,'private.stock_history_audited_capture_state(p_branch,prefix.baseline_id)');
  END IF;
  EXECUTE replace(definition,body,patched);
 END LOOP;
END $readers$;
