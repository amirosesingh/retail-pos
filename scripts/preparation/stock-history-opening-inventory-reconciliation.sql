-- Schema only. Require the enrolled till's signed stock quantities to match
-- hosted inventory under the existing cutoff guard. The runner owns the transaction.
ALTER TABLE private.stock_history_cutover_leases ADD COLUMN IF NOT EXISTS inventory_mismatch_claim jsonb;

CREATE OR REPLACE FUNCTION private.stock_history_opening_inventory_hash(p_pairs jsonb)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path='' AS $fn$
 SELECT encode(sha256(convert_to(coalesce(string_agg((item->>'id')||':'||(item->>'quantity'),
  E'\n' ORDER BY (item->>'id') COLLATE "C"),''),'UTF8')),'hex')
 FROM jsonb_array_elements(p_pairs) item
$fn$;
REVOKE ALL ON FUNCTION private.stock_history_opening_inventory_hash(jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.pos_stock_history_automatic_rollout_roster(
 p_subject text,p_terminal text,p_project text,p_branch text,p_id uuid,p_database uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 lease private.stock_history_cutover_leases%ROWTYPE;
 candidate jsonb;
 roster jsonb;
BEGIN
 lease:=private.stock_history_cutover_enrolled_lease(p_subject,p_terminal,p_project,p_branch,p_id,p_database);
 IF lease.automatic_rollout_since IS NULL OR lease.witness_subject IS DISTINCT FROM p_subject
  OR lease.witness_terminal IS DISTINCT FROM p_terminal OR lease.armed_at IS NOT NULL OR lease.released_at IS NOT NULL
  OR lease.expired_write_at IS NOT NULL OR clock_timestamp()>=lease.expires_at
  OR NOT EXISTS(SELECT 1 FROM private.stock_history_cutover_scope WHERE store_id=p_branch AND project_origin=p_project AND active_id=p_id)
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_LEASE_CLOSED'; END IF;
 PERFORM private.stock_history_cutover_roster(p_branch);
 candidate:=private.stock_history_opening_candidate(p_branch);
 IF (candidate->>'pairCount')::integer NOT BETWEEN 0 AND 10000
  OR NOT (candidate->'reasons' <@ '["UNVALIDATED_STOCK_EFFECTS"]'::jsonb)
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_SOURCE_CHANGED'; END IF;
 SELECT coalesce(jsonb_agg(item->>'id' ORDER BY (item->>'id') COLLATE "C"),'[]'::jsonb)
 INTO roster FROM jsonb_array_elements(candidate->'pairs') item;
 IF jsonb_array_length(roster) IS DISTINCT FROM (candidate->>'pairCount')::integer
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_SOURCE_CHANGED'; END IF;
 RETURN jsonb_build_object('branchId',p_branch,'stocktakeId',p_id,'databaseId',p_database,'productIds',roster);
END $fn$;
REVOKE ALL ON FUNCTION public.pos_stock_history_automatic_rollout_roster(text,text,text,text,uuid,uuid)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pos_stock_history_automatic_rollout_roster(text,text,text,text,uuid,uuid) TO service_role;

-- Preserve the exact physical-count and synthetic-pilot proof profiles.
-- Automatic openings use a distinct domain on the same authenticated frontier.
DO $proof$
DECLARE
 sig regprocedure:='private.stock_history_cutover_proofs(text,text,private.stock_history_cutover_leases,text,timestamptz,jsonb)'::regprocedure;
 body text;
 normalized text;
 definition text;
 old_fields text:=$needle$(SELECT count(*) FROM jsonb_object_keys(claim))<>6 OR EXISTS$needle$;
 new_fields text:=$needle$(SELECT count(*) FROM jsonb_object_keys(claim))<>
    (CASE WHEN p_lease.automatic_rollout_since IS NOT NULL AND p_phase='arm' THEN 7 ELSE 6 END)
   OR (p_lease.automatic_rollout_since IS NOT NULL AND p_phase='arm' AND
       (jsonb_typeof(claim->'inventoryHash') IS DISTINCT FROM 'string' OR claim->>'inventoryHash'!~'^[a-f0-9]{64}$'))
   OR ((p_lease.automatic_rollout_since IS NULL OR p_phase<>'arm') AND claim?'inventoryHash') OR EXISTS$needle$;
 old_domain text:=$needle$ARRAY['stock401-pause-v1',p_phase,p_project,p_branch,p_lease.id::text,$needle$;
 new_domain text:=$needle$ARRAY[CASE WHEN x?'inventoryHash' THEN 'stock401-pause-v2' ELSE 'stock401-pause-v1' END,p_phase,p_project,p_branch,p_lease.id::text,$needle$;
 old_tail text:=$needle$x->>'localFencedAt',x->>'localExpiresAt'],chr(31))$needle$;
 new_tail text:=$needle$x->>'localFencedAt',x->>'localExpiresAt']||
    CASE WHEN x?'inventoryHash' THEN ARRAY[x->>'inventoryHash'] ELSE ARRAY[]::text[] END,chr(31))$needle$;
BEGIN
 SELECT prosrc,pg_get_functiondef(oid) INTO STRICT body,definition FROM pg_proc WHERE oid=sig;
 normalized:=replace(body,E'\r\n',E'\n');
 IF md5(normalized)<>'318608690b3831ce280e6f77c68af88e' THEN
  IF position(new_fields IN normalized)>0 AND position(new_domain IN normalized)>0 AND position(new_tail IN normalized)>0
   AND md5(replace(replace(replace(normalized,new_fields,old_fields),new_domain,old_domain),new_tail,old_tail))='318608690b3831ce280e6f77c68af88e'
  THEN RETURN; END IF;
  RAISE EXCEPTION 'STOCK_CUTOVER_INVENTORY_PROOF_DEPENDENCY_CHANGED';
 END IF;
 IF position(old_fields IN normalized)=0 OR position(old_domain IN normalized)=0 OR position(old_tail IN normalized)=0
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_INVENTORY_PROOF_DEPENDENCY_CHANGED'; END IF;
 normalized:=replace(replace(replace(normalized,old_fields,new_fields),old_domain,new_domain),old_tail,new_tail);
 EXECUTE replace(definition,body,normalized);
END $proof$;

DO $activation$
DECLARE
 sig regprocedure:='public.pos_stock_history_activate_rollout(text,text,text,text,uuid,jsonb)'::regprocedure;
 body text;
 normalized text;
 definition text;
 anchor text:=$needle$ cutoff_raw:=private.stock_history_cutover_utc(activated_at);$needle$;
 comparison text:=$needle$ IF gate.existing_shop_proof IS NOT NULL AND
   (lease.automatic_rollout_since IS NULL OR jsonb_array_length(proof_claims)<>1 OR
    proof_claims->0->>'inventoryHash' IS DISTINCT FROM private.stock_history_opening_inventory_hash(candidate->'pairs'))
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_INVENTORY_MISMATCH'; END IF;
$needle$;
BEGIN
 SELECT prosrc,pg_get_functiondef(oid) INTO STRICT body,definition FROM pg_proc WHERE oid=sig;
 normalized:=replace(body,E'\r\n',E'\n');
 IF md5(normalized)<>'b5963cb54f36d942aec5ab4a588ccd2e' THEN
  IF position(comparison||anchor IN normalized)>0
   AND md5(replace(normalized,comparison||anchor,anchor))='b5963cb54f36d942aec5ab4a588ccd2e'
  THEN RETURN; END IF;
  RAISE EXCEPTION 'STOCK_CUTOVER_INVENTORY_ACTIVATION_DEPENDENCY_CHANGED';
 END IF;
 IF position(anchor IN normalized)=0 THEN RAISE EXCEPTION 'STOCK_CUTOVER_INVENTORY_ACTIVATION_DEPENDENCY_CHANGED'; END IF;
 EXECUTE replace(definition,body,replace(normalized,anchor,comparison||anchor));
END $activation$;

-- A verified mismatch rejects the opening and releases both writers through
-- the existing release protocol. Preserve the exact claim for response loss.
DO $finish$
DECLARE
 sig regprocedure:='public.pos_stock_history_finish_automatic_rollout(text,text,text,text,uuid,timestamptz,timestamptz,jsonb)'::regprocedure;
 body text;
 normalized text;
 definition text;
 anchor text:=$needle$ opening:=public.pos_stock_history_activate_rollout(p_subject,p_terminal,p_project,p_branch,p_id,p_proofs);$needle$;
 recovery text:=$needle$ BEGIN
  opening:=public.pos_stock_history_activate_rollout(p_subject,p_terminal,p_project,p_branch,p_id,p_proofs);
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM<>'STOCK_CUTOVER_INVENTORY_MISMATCH' THEN RAISE; END IF;
  PERFORM public.pos_stock_history_release_stocktake_pause(p_subject,p_terminal,p_project,p_branch,p_id);
  UPDATE private.stock_history_cutover_leases SET inventory_mismatch_claim=p_proofs->0
   WHERE id=p_id AND store_id=p_branch AND automatic_rollout_since=p_since;
  RETURN jsonb_build_object('branchId',p_branch,'state','waiting','reason','ROLLOUT_INVENTORY_MISMATCH','stocktakeId',p_id,
   'fenceGeneration',p_proofs->0->>'fenceGeneration');
 END;$needle$;
BEGIN
 SELECT prosrc,pg_get_functiondef(oid) INTO STRICT body,definition FROM pg_proc WHERE oid=sig;
 normalized:=replace(body,E'\r\n',E'\n');
 IF md5(normalized)<>'406be802dbad9d88f8542e2a35e6862a' THEN
  IF position(recovery IN normalized)>0 AND md5(replace(normalized,recovery,anchor))='406be802dbad9d88f8542e2a35e6862a'
  THEN RETURN; END IF;
  RAISE EXCEPTION 'STOCK_CUTOVER_INVENTORY_FINISH_DEPENDENCY_CHANGED';
 END IF;
 IF position(anchor IN normalized)=0 THEN RAISE EXCEPTION 'STOCK_CUTOVER_INVENTORY_FINISH_DEPENDENCY_CHANGED'; END IF;
 EXECUTE replace(definition,body,replace(normalized,anchor,recovery));
END $finish$;

DO $resume$
DECLARE
 sig regprocedure:='public.pos_stock_history_start_automatic_rollout(text,text,text,text,uuid,timestamptz,timestamptz)'::regprocedure;
 body text;
 normalized text;
 definition text;
 anchor text:=$needle$  IF gate.active_id IS DISTINCT FROM lease.id OR lease.released_at IS NOT NULL OR lease.expired_write_at IS NOT NULL$needle$;
 recovery text:=$needle$  IF lease.released_at IS NOT NULL AND lease.inventory_mismatch_claim->>'terminalId'=p_terminal
   AND lease.inventory_mismatch_claim->>'databaseId'=p_database::text
   AND (lease.witness_id,lease.witness_subject,lease.witness_terminal) IS NOT DISTINCT FROM (actor,p_subject,p_terminal)
  THEN RETURN jsonb_build_object('branchId',p_branch,'state','waiting','reason','ROLLOUT_INVENTORY_MISMATCH',
   'stocktakeId',lease.id,'fenceGeneration',lease.inventory_mismatch_claim->>'fenceGeneration'); END IF;
$needle$;
BEGIN
 SELECT prosrc,pg_get_functiondef(oid) INTO STRICT body,definition FROM pg_proc WHERE oid=sig;
 normalized:=replace(body,E'\r\n',E'\n');
 IF md5(normalized)<>'1e9b6cfb2d9dbf2f6fb6aa5a7ca3fec6' THEN
  IF position(recovery||anchor IN normalized)>0
   AND md5(replace(normalized,recovery||anchor,anchor))='1e9b6cfb2d9dbf2f6fb6aa5a7ca3fec6'
  THEN RETURN; END IF;
  RAISE EXCEPTION 'STOCK_CUTOVER_INVENTORY_RESUME_DEPENDENCY_CHANGED';
 END IF;
 IF position(anchor IN normalized)=0 THEN RAISE EXCEPTION 'STOCK_CUTOVER_INVENTORY_RESUME_DEPENDENCY_CHANGED'; END IF;
 EXECUTE replace(definition,body,replace(normalized,anchor,recovery||anchor));
END $resume$;

DO $progress$
DECLARE
 sig regprocedure:='public.pos_stock_history_rollout_progress(text,text,text,text)'::regprocedure;
 body text;
 normalized text;
 definition text;
 anchor text:=$needle$ RETURN public.pos_stock_history_rollout_readiness(p_actor,p_terminal,p_project,p_branch);$needle$;
 status text:=$needle$ IF EXISTS(SELECT 1 FROM private.stock_history_cutover_scope g
  JOIN LATERAL (SELECT l.inventory_mismatch_claim FROM private.stock_history_cutover_leases l
   WHERE l.store_id=g.store_id AND l.automatic_rollout_since IS NOT NULL
   ORDER BY l.automatic_rollout_since DESC LIMIT 1) latest ON true
  WHERE g.store_id=p_branch AND g.project_origin=p_project AND g.retired_at IS NULL AND latest.inventory_mismatch_claim IS NOT NULL)
 THEN RETURN public.pos_stock_history_rollout_readiness(p_actor,p_terminal,p_project,p_branch)||
  jsonb_build_object('opening',jsonb_build_object('state','needs_reconciliation')); END IF;
$needle$;
BEGIN
 SELECT prosrc,pg_get_functiondef(oid) INTO STRICT body,definition FROM pg_proc WHERE oid=sig;
 normalized:=replace(body,E'\r\n',E'\n');
 IF md5(normalized)<>'a3ff16c048acc132353e89847d44b886' THEN
  IF position(status||anchor IN normalized)>0 AND md5(replace(normalized,status||anchor,anchor))='a3ff16c048acc132353e89847d44b886'
  THEN RETURN; END IF;
  RAISE EXCEPTION 'STOCK_CUTOVER_INVENTORY_PROGRESS_DEPENDENCY_CHANGED';
 END IF;
 IF position(anchor IN normalized)=0 THEN RAISE EXCEPTION 'STOCK_CUTOVER_INVENTORY_PROGRESS_DEPENDENCY_CHANGED'; END IF;
 EXECUTE replace(definition,body,replace(normalized,anchor,status||anchor));
END $progress$;
