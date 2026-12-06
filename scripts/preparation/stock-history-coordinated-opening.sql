-- Schema only. Approved Beta enrollment and pause settings remain scoped to
-- one shop. Every participating till must supply its own fenced stock proof.
DO $preflight$
BEGIN
 IF to_regprocedure('private.stock_history_opening_inventory_hash(jsonb)') IS NULL
  OR to_regprocedure('public.pos_stock_history_rollout_progress(text,text,text,text)') IS NULL
  OR to_regprocedure('public.pos_stock_history_finish_automatic_rollout(text,text,text,text,uuid,timestamptz,timestamptz,jsonb)') IS NULL THEN
  RAISE EXCEPTION 'STOCK_CUTOVER_COORDINATION_DEPENDENCY_REQUIRED';
 END IF;
END $preflight$;

CREATE TABLE IF NOT EXISTS private.stock_history_automatic_opening_claims(
 lease_id uuid NOT NULL REFERENCES private.stock_history_cutover_leases(id),
 terminal_id uuid NOT NULL,
 database_id uuid NOT NULL,
 challenge_id uuid NOT NULL REFERENCES private.stock_history_frontier_receipts(challenge_id),
 claim jsonb NOT NULL CHECK(jsonb_typeof(claim)='object'),
 PRIMARY KEY(lease_id,terminal_id), UNIQUE(lease_id,database_id), UNIQUE(challenge_id)
);
ALTER TABLE private.stock_history_automatic_opening_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.stock_history_automatic_opening_claims FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION private.stock_history_rollout_has_retired_writers(p_branch text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 SELECT EXISTS(SELECT 1 FROM public.terminal_tokens t WHERE t.location_id=p_branch
   AND (t.is_claimed OR t.claimed_at IS NOT NULL)
   AND (t.revoked_at IS NOT NULL OR (t.status IN('active','used')) IS NOT TRUE))
$fn$;
REVOKE ALL ON FUNCTION private.stock_history_rollout_has_retired_writers(text) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.pos_stock_history_rollout_status(p_actor text,p_terminal text,p_project text,p_branch text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE status jsonb;
BEGIN
 status:=public.pos_stock_history_rollout_progress(p_actor,p_terminal,p_project,p_branch);
 IF status->'opening' IS NULL AND private.stock_history_rollout_has_retired_writers(p_branch) THEN
  RETURN jsonb_set(status,'{reasons}',(status->'reasons')||'["ROLLOUT_RETIRED_WRITERS_UNCONFIRMED"]'::jsonb);
 END IF;
 RETURN status;
END $fn$;
REVOKE ALL ON FUNCTION public.pos_stock_history_rollout_status(text,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pos_stock_history_rollout_status(text,text,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.pos_stock_history_enroll_rollout_shop(p_actor text,p_terminal text,p_project text,
 p_branch text,p_writers jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE shop public.stores%ROWTYPE; gate private.stock_history_cutover_scope%ROWTYPE;
 roster jsonb; writers jsonb; writer jsonb; receipts uuid[]; coordinator jsonb; coordinator_receipt uuid; rel text;
BEGIN
 PERFORM private.stock_history_opening_authorize(p_actor,p_terminal,p_branch);
 IF p_project IS NULL OR p_project COLLATE "C" !~ '^https://[A-Za-z0-9.-]+(?::[0-9]{1,5})?$'
  OR current_setting('transaction_isolation')<>'read committed' OR jsonb_typeof(p_writers) IS DISTINCT FROM 'array'
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_ENROLLMENT_INVALID';END IF;
 IF jsonb_array_length(p_writers) NOT BETWEEN 1 AND 16 THEN RAISE EXCEPTION 'STOCK_CUTOVER_ENROLLMENT_INVALID';END IF;
 FOR writer IN SELECT value FROM jsonb_array_elements(p_writers) LOOP
  IF jsonb_typeof(writer) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(writer))<>2
   OR EXISTS(SELECT 1 FROM (VALUES('terminalId'),('databaseId')) fields(name)
    WHERE jsonb_typeof(writer->name) IS DISTINCT FROM 'string' OR (writer->>name)!~'^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$')
  THEN RAISE EXCEPTION 'STOCK_CUTOVER_ENROLLMENT_INVALID';END IF;
 END LOOP;
 SELECT jsonb_agg(x ORDER BY (x->>'terminalId') COLLATE "C") INTO writers FROM jsonb_array_elements(p_writers) x;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(writers) x GROUP BY x->>'terminalId' HAVING count(*)>1)
  OR EXISTS(SELECT 1 FROM jsonb_array_elements(writers) x GROUP BY x->>'databaseId' HAVING count(*)>1)
  OR (p_terminal IS NOT NULL AND p_terminal IS DISTINCT FROM writers->0->>'terminalId')
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_ENROLLMENT_INVALID';END IF;
 coordinator:=writers->0;
 IF private.stock_history_rollout_has_retired_writers(p_branch) THEN
  RETURN jsonb_build_object('branchId',p_branch,'status','waiting','reasons',jsonb_build_array('ROLLOUT_RETIRED_WRITERS_UNCONFIRMED'));
 END IF;
 IF jsonb_array_length(writers)=1 THEN
  RETURN public.pos_stock_history_enroll_existing_shop(p_actor,p_terminal,p_project,p_branch,
   (coordinator->>'terminalId')::uuid,(coordinator->>'databaseId')::uuid);
 END IF;
 IF NOT pg_try_advisory_xact_lock(hashtextextended('stock-history-existing-shop-enrollment',0)) THEN
  RAISE EXCEPTION 'STOCK_CUTOVER_ENROLLMENT_BUSY';END IF;
 SELECT * INTO gate FROM private.stock_history_cutover_scope WHERE store_id=p_branch;
 IF FOUND THEN
  IF gate.retired_at IS NOT NULL OR gate.project_origin IS DISTINCT FROM p_project OR gate.existing_shop_proof IS NULL
   OR gate.existing_shop_proof->'writers' IS DISTINCT FROM writers THEN RAISE EXCEPTION 'STOCK_CUTOVER_ENROLLMENT_CONFLICT';END IF;
  PERFORM private.stock_history_cutover_roster(p_branch);
  RETURN jsonb_build_object('branchId',p_branch,'status','enrolled');
 END IF;
 IF EXISTS(SELECT 1 FROM private.stock_history_cutover_scope WHERE retired_at IS NULL AND existing_shop_proof IS NOT NULL) THEN
  RETURN jsonb_build_object('branchId',p_branch,'status','waiting','reasons',jsonb_build_array('ROLLOUT_EXISTING_SHOP_SLOT_IN_USE'));
 END IF;

 roster:=private.stock_history_opening_claimed_roster(p_branch);
 IF (SELECT jsonb_agg(t->0 ORDER BY (t->>0) COLLATE "C") FROM jsonb_array_elements(roster) t)
   IS DISTINCT FROM (SELECT jsonb_agg(w->'terminalId' ORDER BY (w->>'terminalId') COLLATE "C") FROM jsonb_array_elements(writers) w)
  OR EXISTS(SELECT 1 FROM jsonb_array_elements(roster) t WHERE t->>1 IS DISTINCT FROM 'pc'
    OR (t->>2 IN('active','used')) IS NOT TRUE OR t->>3 IS NOT NULL)
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_ROSTER_UNCONFIRMED';END IF;
 SELECT array_agg(r.challenge_id ORDER BY (w->>'terminalId') COLLATE "C") INTO receipts
 FROM jsonb_array_elements(writers) w JOIN LATERAL (
  SELECT f.challenge_id FROM private.stock_history_frontier_receipts f
  JOIN private.stock_history_frontier_challenges c ON c.id=f.challenge_id
  WHERE (f.project_origin,f.store_id,f.terminal_id,f.database_guid)=(p_project,p_branch,w->>'terminalId',(w->>'databaseId')::uuid)
   AND f.prefix_state='accepted' AND c.expires_at>clock_timestamp()
  ORDER BY f.accepted_at DESC,f.challenge_id DESC LIMIT 1
 ) r ON true;
 IF cardinality(receipts) IS DISTINCT FROM jsonb_array_length(writers)
  OR (SELECT count(*) FROM private.stock_history_opening_latest_frontiers(p_project,p_branch,roster,'-infinity'::timestamptz,receipts))
   <>jsonb_array_length(writers)
 THEN RETURN jsonb_build_object('branchId',p_branch,'status','waiting','reasons',jsonb_build_array('ROLLOUT_WRITERS_PENDING'));END IF;

 -- Recheck membership and all accepted sources after taking the same ordered
 -- writer-table locks as the installed one-till enrollment.
 LOCK TABLE public.products,public.terminal_tokens,public.stores,public.stock_transfers,public.stock_transfer_items
  IN ACCESS EXCLUSIVE MODE NOWAIT;
 PERFORM private.stock_history_opening_authorize(p_actor,p_terminal,p_branch);
 SELECT * INTO shop FROM public.stores WHERE id=p_branch AND parent_id IS NULL AND private_catalogue IS TRUE
  AND is_active IS TRUE AND archived_at IS NULL AND group_id IS NOT NULL AND code IS NOT NULL;
 IF NOT FOUND OR EXISTS(SELECT FROM public.stores WHERE parent_id=p_branch)
  OR roster IS DISTINCT FROM private.stock_history_opening_claimed_roster(p_branch)
  OR NOT private.stock_history_opening_capture_ready() OR NOT private.stock_history_cutover_stock_keys_ready(p_branch)
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_ROSTER_UNCONFIRMED';END IF;
 IF (SELECT count(*) FROM private.stock_history_opening_latest_frontiers(p_project,p_branch,roster,'-infinity'::timestamptz,receipts))
     <>jsonb_array_length(writers) OR EXISTS(SELECT 1 FROM private.stock_history_frontier_challenges
      WHERE id=ANY(receipts) AND expires_at<=clock_timestamp())
 THEN RETURN jsonb_build_object('branchId',p_branch,'status','waiting','reasons',jsonb_build_array('ROLLOUT_WRITERS_PENDING'));END IF;
 IF EXISTS(SELECT 1 FROM public.stock_history_baselines WHERE store_id=p_branch AND verification_state='verified') THEN
  RAISE EXCEPTION 'STOCK_CUTOVER_ALREADY_PUBLISHED';END IF;
 coordinator_receipt:=receipts[1];
 INSERT INTO private.stock_history_cutover_scope(store_id,project_origin,cluster_id,marker,existing_shop_proof)
 VALUES(p_branch,p_project,shop.group_id,shop.code,coordinator||jsonb_build_object('approvedBy',p_actor,
  'approvedAt',clock_timestamp(),'challengeId',coordinator_receipt,'writers',writers,'challenges',to_jsonb(receipts)));
 INSERT INTO private.stock_history_cutover_enrollment(store_id,terminal_id,database_id)
 SELECT p_branch,(w->>'terminalId')::uuid,(w->>'databaseId')::uuid FROM jsonb_array_elements(writers) w;
 FOREACH rel IN ARRAY ARRAY['products','terminal_tokens','stores','stock_transfers','stock_transfer_items'] LOOP
  EXECUTE format('CREATE TRIGGER stock_history_cutover_existing_shop_rows BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION private.stock_history_cutover_guard(%L,%L)',rel,p_branch,shop.group_id);
  EXECUTE format('CREATE TRIGGER stock_history_cutover_existing_shop_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION private.stock_history_cutover_guard(%L,%L)',rel,p_branch,shop.group_id);
  EXECUTE format('ALTER TABLE public.%I ENABLE ALWAYS TRIGGER stock_history_cutover_existing_shop_rows',rel);
  EXECUTE format('ALTER TABLE public.%I ENABLE ALWAYS TRIGGER stock_history_cutover_existing_shop_truncate',rel);
 END LOOP;
 PERFORM private.stock_history_cutover_roster(p_branch);
 RETURN jsonb_build_object('branchId',p_branch,'status','enrolled');
END $fn$;
REVOKE ALL ON FUNCTION public.pos_stock_history_enroll_rollout_shop(text,text,text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pos_stock_history_enroll_rollout_shop(text,text,text,text,jsonb) TO service_role;

-- Preserve the installed lease/publication transaction. Generalize only its
-- writer count and final inventory comparison after the supported functions
-- have verified every claim against the exact enrolled cohort and lease.
DO $extend$
DECLARE sig regprocedure; body text; normalized text; definition text; n integer;
 reviewed text[]:=ARRAY['502e75967eeacd6f8c2f98eee3f8e11c','c39345ef79cb1c94ff9064dd45d82ef8',
  'ac4384bf4aed29bd08b59a2762132830','57d5767110fece394020228ab2aa7450'];
 originals text[]:=ARRAY[
  'readiness->>''writers''<>''1'' OR readiness->>''confirmed''<>''1''',
  'jsonb_array_length(proof_claims)<>1 OR' || E'\n' || '    proof_claims->0->>''inventoryHash'' IS DISTINCT FROM private.stock_history_opening_inventory_hash(candidate->''pairs'')',
  'lease.witness_subject IS DISTINCT FROM p_subject' || E'\n' || '  OR lease.witness_terminal IS DISTINCT FROM p_terminal',
  '''writers'',1,''confirmed'',0,''reasons'',''[]''::jsonb,'
 ];
 updates text[]:=ARRAY[
  '(readiness->>''writers'')::int NOT BETWEEN 1 AND 16 OR readiness->>''confirmed'' IS DISTINCT FROM readiness->>''writers''',
  '(SELECT count(DISTINCT proof->>''inventoryHash'') FROM jsonb_array_elements(proof_claims) proof)<>1 OR' || E'\n' ||
   '    proof_claims->0->>''inventoryHash'' IS DISTINCT FROM private.stock_history_opening_inventory_hash(candidate->''pairs'')',
  '(NOT EXISTS(SELECT 1 FROM private.stock_history_cutover_scope g WHERE g.store_id=p_branch AND g.existing_shop_proof?''writers'')' || E'\n' || '    AND (lease.witness_subject IS DISTINCT FROM p_subject OR lease.witness_terminal IS DISTINCT FROM p_terminal))',
  '''writers'',(SELECT count(*) FROM private.stock_history_cutover_enrollment WHERE store_id=p_branch),''confirmed'',0,''reasons'',''[]''::jsonb,'
 ];
 signatures text[]:=ARRAY[
  'public.pos_stock_history_start_automatic_rollout(text,text,text,text,uuid,timestamptz,timestamptz)',
  'public.pos_stock_history_activate_rollout(text,text,text,text,uuid,jsonb)',
  'public.pos_stock_history_automatic_rollout_roster(text,text,text,text,uuid,uuid)',
  'public.pos_stock_history_rollout_progress(text,text,text,text)'
 ];
BEGIN
 FOR n IN 1..cardinality(signatures) LOOP
  sig:=to_regprocedure(signatures[n]);
  SELECT prosrc,pg_get_functiondef(oid) INTO STRICT body,definition FROM pg_proc WHERE oid=sig;
  normalized:=replace(body,E'\r\n',E'\n');
  IF position(updates[n] IN normalized)>0 AND md5(replace(normalized,updates[n],originals[n]))=reviewed[n] THEN CONTINUE;END IF;
  IF md5(normalized)<>reviewed[n] OR position(originals[n] IN normalized)=0 THEN
   RAISE EXCEPTION 'STOCK_CUTOVER_COORDINATION_DEPENDENCY_CHANGED';END IF;
  EXECUTE replace(definition,body,replace(normalized,originals[n],updates[n]));
 END LOOP;
END $extend$;

CREATE OR REPLACE FUNCTION public.pos_stock_history_join_automatic_rollout(p_subject text,p_terminal text,p_project text,
 p_branch text,p_database uuid,p_since timestamptz,p_until timestamptz,p_claim jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE actor uuid; gate private.stock_history_cutover_scope%ROWTYPE; lease private.stock_history_cutover_leases%ROWTYPE;
 own private.stock_history_automatic_opening_claims%ROWTYPE; claims jsonb; roster jsonb;
 challenge uuid; proof_hash text; opened jsonb; opening_cutoff text;
BEGIN
 actor:=private.stock_history_stocktake_authorize(p_subject,p_terminal,p_branch);
 IF p_database IS NULL OR p_since IS NULL OR p_until IS NULL OR NOT isfinite(p_since) OR NOT isfinite(p_until)
  OR p_until-p_since NOT BETWEEN interval '5 minutes' AND interval '24 hours' OR current_setting('transaction_isolation')<>'read committed'
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_INVALID';END IF;
 SELECT * INTO gate FROM private.stock_history_cutover_scope g WHERE g.store_id=p_branch AND g.project_origin=p_project FOR UPDATE NOWAIT;
 IF NOT FOUND OR gate.retired_at IS NOT NULL OR (gate.existing_shop_proof?'writers') IS NOT TRUE OR NOT EXISTS(
  SELECT 1 FROM private.stock_history_cutover_enrollment e WHERE e.store_id=p_branch AND e.terminal_id::text=p_terminal AND e.database_id=p_database)
 THEN RETURN jsonb_build_object('branchId',p_branch,'state','waiting','reason','ROLLOUT_SCOPE_UNCONFIRMED');END IF;
 SELECT * INTO lease FROM private.stock_history_cutover_leases l WHERE l.store_id=p_branch AND l.automatic_rollout_since=p_since;
 IF NOT FOUND THEN
  RETURN jsonb_build_object('branchId',p_branch,'state','waiting','reason','ROLLOUT_WAITING_FOR_COORDINATOR');END IF;
 SELECT * INTO own FROM private.stock_history_automatic_opening_claims c WHERE c.lease_id=lease.id AND c.terminal_id::text=p_terminal;
 IF lease.released_at IS NOT NULL THEN
  SELECT b.cutoff_at_raw INTO opening_cutoff FROM public.stock_history_baselines b WHERE b.id=lease.id AND b.store_id=p_branch AND b.verification_state='verified';
  IF FOUND THEN
   RETURN jsonb_build_object('branchId',p_branch,'state','verified','cutoff',opening_cutoff)||
    CASE WHEN own.claim IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('stocktakeId',lease.id,'fenceGeneration',own.claim->>'fenceGeneration') END;
  END IF;
  IF lease.inventory_mismatch_claim IS NOT NULL AND own.claim IS NOT NULL THEN
   RETURN jsonb_build_object('branchId',p_branch,'state','waiting','reason','ROLLOUT_INVENTORY_MISMATCH',
    'stocktakeId',lease.id,'fenceGeneration',own.claim->>'fenceGeneration');END IF;
 END IF;
 IF gate.active_id IS DISTINCT FROM lease.id OR lease.released_at IS NOT NULL OR lease.armed_at IS NOT NULL
  OR lease.expired_write_at IS NOT NULL OR clock_timestamp()>=lease.expires_at OR lease.expires_at>p_until
 THEN RETURN jsonb_build_object('branchId',p_branch,'state','waiting','reason','ROLLOUT_LEASE_ENDED');END IF;
 roster:=private.stock_history_cutover_roster(p_branch);

 IF p_claim IS NOT NULL AND own.claim IS DISTINCT FROM p_claim THEN
  IF own.claim IS NOT NULL OR jsonb_typeof(p_claim) IS DISTINCT FROM 'object'
   OR (SELECT count(*) FROM jsonb_object_keys(p_claim))<>7 OR p_claim->>'terminalId' IS DISTINCT FROM p_terminal
   OR p_claim->>'databaseId' IS DISTINCT FROM p_database::text
   OR EXISTS(SELECT 1 FROM (VALUES('challengeId'),('fenceGeneration')) ids(name)
    WHERE jsonb_typeof(p_claim->name) IS DISTINCT FROM 'string' OR p_claim->>name!~'^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$')
   OR EXISTS(SELECT 1 FROM (VALUES('localFencedAt'),('localExpiresAt')) fields(name)
    WHERE jsonb_typeof(p_claim->name) IS DISTINCT FROM 'string' OR private.stock_history_ticks(p_claim->>name) IS NULL)
   OR jsonb_typeof(p_claim->'inventoryHash') IS DISTINCT FROM 'string' OR p_claim->>'inventoryHash'!~'^[a-f0-9]{64}$'
  THEN RAISE EXCEPTION 'STOCK_CUTOVER_PROOFS_INVALID';END IF;
  challenge:=(p_claim->>'challengeId')::uuid;
  proof_hash:=encode(sha256(convert_to(array_to_string(ARRAY['stock401-pause-v2','arm',p_project,p_branch,lease.id::text,
   p_terminal,challenge::text,p_database::text,p_claim->>'fenceGeneration',p_claim->>'localFencedAt',p_claim->>'localExpiresAt',
   p_claim->>'inventoryHash'],chr(31)),'UTF8')),'hex');
  IF NOT EXISTS(SELECT 1 FROM private.stock_history_opening_latest_frontiers(p_project,p_branch,roster,lease.issued_at,ARRAY[challenge]) f
   JOIN private.stock_history_frontier_receipts r ON r.challenge_id=challenge AND f.terminal_id=r.terminal_id AND f.database_guid=r.database_guid
   WHERE f.terminal_id=p_terminal AND f.database_guid=p_database AND r.author_id=actor AND r.gap_hash=proof_hash
    AND r.accepted_at<lease.expires_at AND private.stock_history_ticks(p_claim->>'localFencedAt')>=extract(epoch FROM lease.issued_at)*10000000
    AND private.stock_history_ticks(p_claim->>'localExpiresAt')>=extract(epoch FROM lease.expires_at)*10000000
    AND private.stock_history_ticks(r.observed_at_raw)>=private.stock_history_ticks(p_claim->>'localFencedAt')
    AND private.stock_history_ticks(r.observed_at_raw)<private.stock_history_ticks(p_claim->>'localExpiresAt'))
  THEN RAISE EXCEPTION 'STOCK_CUTOVER_PROOFS_UNCONFIRMED';END IF;
  INSERT INTO private.stock_history_automatic_opening_claims VALUES(lease.id,p_terminal::uuid,p_database,challenge,p_claim)
  RETURNING * INTO own;
 END IF;

 IF (lease.witness_id,lease.witness_subject,lease.witness_terminal) IS NOT DISTINCT FROM (actor,p_subject,p_terminal) THEN
  SELECT jsonb_agg(c.claim ORDER BY c.terminal_id) INTO claims FROM private.stock_history_automatic_opening_claims c WHERE c.lease_id=lease.id;
  IF jsonb_array_length(claims)=jsonb_array_length(roster) THEN
   opened:=public.pos_stock_history_finish_automatic_rollout(p_subject,p_terminal,p_project,p_branch,lease.id,p_since,p_until,claims);
   IF opened->>'reason'='ROLLOUT_INVENTORY_MISMATCH' THEN RETURN opened;END IF;
   RETURN jsonb_build_object('branchId',p_branch,'state','verified','cutoff',opened->>'cutoff',
    'stocktakeId',lease.id,'fenceGeneration',own.claim->>'fenceGeneration');
  END IF;
 END IF;
 RETURN jsonb_build_object('branchId',p_branch,'state','draining','stocktakeId',lease.id,'needsProof',own.claim IS NULL);
END $fn$;
REVOKE ALL ON FUNCTION public.pos_stock_history_join_automatic_rollout(text,text,text,text,uuid,timestamptz,timestamptz,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pos_stock_history_join_automatic_rollout(text,text,text,text,uuid,timestamptz,timestamptz,jsonb) TO service_role;
