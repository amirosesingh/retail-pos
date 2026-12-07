-- Schema only. A signed-in administrator and an accepted proof from the
-- configured physical till are required before any branch is enrolled.
DO $preflight$
BEGIN
 IF (SELECT md5(replace(prosrc,E'\r\n',E'\n')) FROM pg_proc
     WHERE oid=to_regprocedure('private.stock_history_cutover_guard_ready(text,text)'))
      IS DISTINCT FROM '1552ed45ed2d659d36099bec4c077aeb'
  OR (SELECT md5(replace(prosrc,E'\r\n',E'\n')) FROM pg_proc
     WHERE oid=to_regprocedure('private.stock_history_cutover_roster(text)'))
      IS DISTINCT FROM 'cc1d54bce03767a027a058c59b49ae40' THEN
  RAISE EXCEPTION 'STOCK_CUTOVER_EXISTING_SHOP_DEPENDENCY_CHANGED';
 END IF;
END $preflight$;

ALTER TABLE private.stock_history_cutover_scope ADD COLUMN existing_shop_proof jsonb
 CHECK(existing_shop_proof IS NULL OR (NOT parallel_scope AND jsonb_typeof(existing_shop_proof)='object'));
DROP INDEX private.stock_history_cutover_scope_current_idx;
CREATE UNIQUE INDEX stock_history_cutover_scope_current_idx
 ON private.stock_history_cutover_scope(singleton) WHERE retired_at IS NULL AND NOT parallel_scope AND existing_shop_proof IS NULL;
-- Keep this first existing-shop rollout in one independently guarded slot.
CREATE UNIQUE INDEX stock_history_cutover_scope_existing_shop_idx
 ON private.stock_history_cutover_scope(singleton) WHERE retired_at IS NULL AND existing_shop_proof IS NOT NULL;

CREATE OR REPLACE FUNCTION private.stock_history_cutover_guard_ready(p_branch text,p_cluster text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 SELECT count(*)=10 FROM (VALUES('products'),('terminal_tokens'),('stores'),('stock_transfers'),('stock_transfer_items')) rel(name)
 CROSS JOIN (VALUES('stock_history_cutover_rows',31),('stock_history_cutover_truncate',34)) variant(name,kind)
 JOIN private.stock_history_cutover_scope scope ON scope.store_id=p_branch AND scope.cluster_id=p_cluster
 JOIN pg_trigger t ON t.tgtype=variant.kind AND t.tgname=CASE
  WHEN scope.existing_shop_proof IS NOT NULL THEN replace(variant.name,'cutover_','cutover_existing_shop_')
  WHEN scope.parallel_scope THEN replace(variant.name,'cutover_','cutover_parallel_') ELSE variant.name END
 WHERE t.tgrelid=to_regclass(format('public.%I',rel.name)) AND t.tgenabled='A' AND NOT t.tgisinternal AND t.tgnargs=2
  AND t.tgfoid=to_regprocedure('private.stock_history_cutover_guard()') AND t.tgqual IS NULL AND t.tgattr=''::int2vector
  AND t.tgargs=convert_to(p_branch,'UTF8')||decode('00','hex')||convert_to(p_cluster,'UTF8')||decode('00','hex')
$fn$;

CREATE OR REPLACE FUNCTION private.stock_history_cutover_roster(p_branch text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE scope private.stock_history_cutover_scope%ROWTYPE;claimed jsonb;enrolled jsonb;
BEGIN
 SELECT * INTO scope FROM private.stock_history_cutover_scope WHERE store_id=p_branch;
 IF NOT FOUND OR NOT private.stock_history_cutover_guard_ready(p_branch,scope.cluster_id) OR NOT EXISTS(
  SELECT 1 FROM public.stores s WHERE s.id=p_branch AND s.code=scope.marker AND s.group_id=scope.cluster_id
    AND s.parent_id IS NULL AND s.is_active IS TRUE AND s.archived_at IS NULL AND s.private_catalogue IS TRUE)
  OR EXISTS(SELECT 1 FROM public.stores s WHERE s.id<>p_branch AND
   (s.parent_id=p_branch OR (scope.existing_shop_proof IS NULL AND s.group_id=scope.cluster_id)))
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_SCOPE_UNCONFIRMED';END IF;
 claimed:=private.stock_history_opening_claimed_roster(p_branch);
 SELECT COALESCE(jsonb_agg(terminal_id::text ORDER BY terminal_id),'[]'::jsonb) INTO enrolled
  FROM private.stock_history_cutover_enrollment WHERE store_id=p_branch;
 IF jsonb_array_length(claimed) NOT BETWEEN 1 AND 16 OR EXISTS(SELECT 1 FROM jsonb_array_elements(claimed) t
   WHERE t->>1 IS DISTINCT FROM 'pc' OR (t->>2 IN ('active','used')) IS NOT TRUE OR t->>3 IS NOT NULL)
  OR EXISTS(SELECT 1 FROM public.terminal_tokens t WHERE t.location_id=p_branch AND t.management_sync_enabled IS TRUE)
  OR EXISTS(SELECT 1 FROM public.terminal_tokens t WHERE t.location_id<>p_branch
    AND private.stock_history_cutover_branch_matches(t.location_id,p_branch) AND (t.is_claimed OR t.claimed_at IS NOT NULL))
  OR enrolled IS DISTINCT FROM (SELECT jsonb_agg(t->0 ORDER BY t->>0) FROM jsonb_array_elements(claimed) t)
  OR (scope.existing_shop_proof IS NOT NULL AND claimed->0->>0 IS DISTINCT FROM scope.existing_shop_proof->>'terminalId')
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_ROSTER_UNCONFIRMED';END IF;
 RETURN claimed;
END $fn$;

CREATE FUNCTION public.pos_stock_history_enroll_existing_shop(
 p_actor text,p_terminal text,p_project text,p_branch text,p_writer uuid,p_database uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 shop public.stores%ROWTYPE;
 gate private.stock_history_cutover_scope%ROWTYPE;
 proof private.stock_history_frontier_receipts%ROWTYPE;
 claimed jsonb;
 rel text;
BEGIN
 PERFORM private.stock_history_opening_authorize(p_actor,p_terminal,p_branch);
 IF p_project IS NULL OR p_project COLLATE "C" !~ '^https://[A-Za-z0-9.-]+(?::[0-9]{1,5})?$'
  OR p_writer IS NULL OR p_database IS NULL OR current_setting('transaction_isolation')<>'read committed' THEN
  RAISE EXCEPTION 'STOCK_CUTOVER_ENROLLMENT_INVALID';
 END IF;
 IF NOT pg_try_advisory_xact_lock(hashtextextended('stock-history-existing-shop-enrollment',0)) THEN
  RAISE EXCEPTION 'STOCK_CUTOVER_ENROLLMENT_BUSY';
 END IF;
 SELECT * INTO gate FROM private.stock_history_cutover_scope WHERE store_id=p_branch;
 IF FOUND THEN
  IF gate.retired_at IS NOT NULL OR gate.project_origin IS DISTINCT FROM p_project
   OR gate.existing_shop_proof->>'terminalId' IS DISTINCT FROM p_writer::text
   OR gate.existing_shop_proof->>'databaseId' IS DISTINCT FROM p_database::text THEN
   RAISE EXCEPTION 'STOCK_CUTOVER_ENROLLMENT_CONFLICT';
  END IF;
  PERFORM private.stock_history_cutover_roster(p_branch);
  RETURN jsonb_build_object('branchId',p_branch,'status','enrolled');
 END IF;
 IF EXISTS(SELECT FROM private.stock_history_cutover_scope WHERE retired_at IS NULL AND existing_shop_proof IS NOT NULL) THEN
  RETURN jsonb_build_object('branchId',p_branch,'status','waiting','reasons',jsonb_build_array('ROLLOUT_EXISTING_SHOP_SLOT_IN_USE'));
 END IF;

 -- Check for a candidate before requesting locks on the live writer tables.
 IF NOT EXISTS(SELECT FROM private.stock_history_frontier_receipts f JOIN private.stock_history_frontier_challenges c ON c.id=f.challenge_id
  WHERE (f.project_origin,f.store_id,f.terminal_id,f.database_guid)=(p_project,p_branch,p_writer::text,p_database)
    AND f.prefix_state='accepted' AND c.expires_at>clock_timestamp()) THEN
  RETURN jsonb_build_object('branchId',p_branch,'status','waiting','reasons',jsonb_build_array('ROLLOUT_WRITERS_PENDING'));
 END IF;
 -- The same NOWAIT handoff as the existing guarded pilot enrollment ensures
 -- all earlier stock writers finish before the branch acquires a guard.
 LOCK TABLE public.products,public.terminal_tokens,public.stores,public.stock_transfers,public.stock_transfer_items
  IN ACCESS EXCLUSIVE MODE NOWAIT;
 PERFORM private.stock_history_opening_authorize(p_actor,p_terminal,p_branch);
 SELECT * INTO shop FROM public.stores WHERE id=p_branch AND parent_id IS NULL AND private_catalogue IS TRUE
  AND is_active IS TRUE AND archived_at IS NULL AND group_id IS NOT NULL AND code IS NOT NULL;
 IF NOT FOUND OR EXISTS(SELECT FROM public.stores WHERE parent_id=p_branch)
  OR NOT private.stock_history_opening_capture_ready() OR NOT private.stock_history_cutover_stock_keys_ready(p_branch) THEN
  RAISE EXCEPTION 'STOCK_CUTOVER_ROSTER_UNCONFIRMED';
 END IF;
 claimed:=private.stock_history_opening_claimed_roster(p_branch);
 IF jsonb_array_length(claimed)<>1 OR claimed->0->>0 IS DISTINCT FROM p_writer::text
  OR claimed->0->>1 IS DISTINCT FROM 'pc' OR (claimed->0->>2 IN('active','used')) IS NOT TRUE OR claimed->0->>3 IS NOT NULL
  OR EXISTS(SELECT FROM public.terminal_tokens WHERE id::text=p_writer::text AND management_sync_enabled IS TRUE) THEN
  RAISE EXCEPTION 'STOCK_CUTOVER_ROSTER_UNCONFIRMED';
 END IF;

 SELECT f.* INTO proof FROM private.stock_history_frontier_receipts f JOIN private.stock_history_frontier_challenges c ON c.id=f.challenge_id
 WHERE (f.project_origin,f.store_id,f.terminal_id,f.database_guid)=(p_project,p_branch,p_writer::text,p_database)
  AND f.prefix_state='accepted' AND c.expires_at>clock_timestamp()
 ORDER BY f.accepted_at DESC,f.challenge_id DESC LIMIT 1;
 IF NOT FOUND OR NOT EXISTS(SELECT FROM private.stock_history_opening_latest_frontiers(
  p_project,p_branch,claimed,'-infinity'::timestamptz,ARRAY[proof.challenge_id]) f
  WHERE (f.terminal_id,f.database_guid)=(p_writer::text,p_database)) THEN
  RETURN jsonb_build_object('branchId',p_branch,'status','waiting','reasons',jsonb_build_array('ROLLOUT_WRITERS_PENDING'));
 END IF;
 PERFORM private.stock_history_frontier_identity(p_project,p_branch,p_writer::text,proof.author_id,proof.key_id);
 IF EXISTS(SELECT FROM public.stock_history_baselines b WHERE b.store_id=p_branch AND b.verification_state='verified') THEN
  RAISE EXCEPTION 'STOCK_CUTOVER_ALREADY_PUBLISHED';
 END IF;

 INSERT INTO private.stock_history_cutover_scope(store_id,project_origin,cluster_id,marker,existing_shop_proof)
 VALUES(p_branch,p_project,shop.group_id,shop.code,jsonb_build_object('approvedBy',p_actor,'terminalId',p_writer,
  'databaseId',p_database,'challengeId',proof.challenge_id,'frontierHash',proof.frontier_hash,'approvedAt',clock_timestamp()));
 INSERT INTO private.stock_history_cutover_enrollment(store_id,terminal_id,database_id) VALUES(p_branch,p_writer,p_database);
 FOREACH rel IN ARRAY ARRAY['products','terminal_tokens','stores','stock_transfers','stock_transfer_items'] LOOP
  EXECUTE format('CREATE TRIGGER stock_history_cutover_existing_shop_rows BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION private.stock_history_cutover_guard(%L,%L)',
   rel,p_branch,shop.group_id);
  EXECUTE format('CREATE TRIGGER stock_history_cutover_existing_shop_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION private.stock_history_cutover_guard(%L,%L)',
   rel,p_branch,shop.group_id);
  EXECUTE format('ALTER TABLE public.%I ENABLE ALWAYS TRIGGER stock_history_cutover_existing_shop_rows',rel);
  EXECUTE format('ALTER TABLE public.%I ENABLE ALWAYS TRIGGER stock_history_cutover_existing_shop_truncate',rel);
 END LOOP;
 PERFORM private.stock_history_cutover_roster(p_branch);
 RETURN jsonb_build_object('branchId',p_branch,'status','enrolled');
END $fn$;
REVOKE ALL ON FUNCTION public.pos_stock_history_enroll_existing_shop(text,text,text,text,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pos_stock_history_enroll_existing_shop(text,text,text,text,uuid,uuid) TO service_role;
