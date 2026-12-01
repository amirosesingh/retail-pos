-- Schema only. A reviewed Beta approval window and the enrolled till authorize
-- runtime use. The migration runner owns the transaction.
DO $guard$
BEGIN
 IF to_regprocedure('private.stock_history_first_opening_snapshot_effects(text,timestamptz,jsonb,jsonb)') IS NULL
  OR to_regprocedure('public.pos_stock_history_rollout_readiness(text,text,text,text)') IS NULL
  OR NOT EXISTS(SELECT 1 FROM pg_attribute
   WHERE attrelid='private.stock_history_cutover_scope'::regclass AND attname='existing_shop_proof' AND NOT attisdropped)
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_AUTOMATIC_DEPENDENCY_REQUIRED'; END IF;
END $guard$;

ALTER TABLE private.stock_history_cutover_leases ADD COLUMN IF NOT EXISTS automatic_rollout_since timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS stock_history_cutover_automatic_window
 ON private.stock_history_cutover_leases(store_id,automatic_rollout_since) WHERE automatic_rollout_since IS NOT NULL;

CREATE OR REPLACE FUNCTION public.pos_stock_history_start_automatic_rollout(
 p_subject text,p_terminal text,p_project text,p_branch text,p_database uuid,p_since timestamptz,p_until timestamptz
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 actor uuid;
 gate private.stock_history_cutover_scope%ROWTYPE;
 lease private.stock_history_cutover_leases%ROWTYPE;
 opening public.stock_history_baselines%ROWTYPE;
 approved_at timestamptz;
 readiness jsonb;
 claim jsonb;
 prepared jsonb;
BEGIN
 actor:=private.stock_history_stocktake_authorize(p_subject,p_terminal,p_branch);
 IF p_database IS NULL OR p_since IS NULL OR p_until IS NULL OR NOT isfinite(p_since) OR NOT isfinite(p_until)
  OR p_until-p_since NOT BETWEEN interval '5 minutes' AND interval '24 hours'
  OR current_setting('transaction_isolation')<>'read committed'
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_INVALID'; END IF;
 SELECT * INTO gate FROM private.stock_history_cutover_scope WHERE store_id=p_branch AND project_origin=p_project FOR UPDATE NOWAIT;
 IF NOT FOUND OR gate.retired_at IS NOT NULL
  OR gate.existing_shop_proof->>'terminalId' IS DISTINCT FROM p_terminal
  OR gate.existing_shop_proof->>'databaseId' IS DISTINCT FROM p_database::text
 THEN RETURN jsonb_build_object('branchId',p_branch,'state','waiting','reason','ROLLOUT_SCOPE_UNCONFIRMED'); END IF;

 SELECT b.* INTO opening FROM public.stock_history_heads h JOIN public.stock_history_baselines b
  ON (b.id,b.store_id)=(h.baseline_id,h.store_id) WHERE h.store_id=p_branch AND b.verification_state='verified';
 IF NOT FOUND THEN
  SELECT * INTO opening FROM public.stock_history_baselines WHERE store_id=p_branch AND verification_state='verified'
   ORDER BY cutoff_ticks DESC,id DESC LIMIT 1;
 END IF;
 IF FOUND THEN
  -- The committed receipt also lets Main release its original SQL Server
  -- fence after a lost reply or restart. The release reader rechecks scope.
  SELECT * INTO lease FROM private.stock_history_cutover_leases WHERE id=opening.id AND store_id=p_branch
   AND automatic_rollout_since IS NOT NULL AND released_at IS NOT NULL;
  claim:=opening.terminal_watermarks->'proofs'->0;
  IF FOUND AND claim->>'terminalId'=p_terminal AND claim->>'databaseId'=p_database::text THEN
   RETURN jsonb_build_object('branchId',p_branch,'state','verified','cutoff',opening.cutoff_at_raw,
    'stocktakeId',lease.id,'fenceGeneration',claim->>'fenceGeneration');
  END IF;
  RETURN jsonb_build_object('branchId',p_branch,'state','verified','cutoff',opening.cutoff_at_raw);
 END IF;

 approved_at:=clock_timestamp();
 IF approved_at<p_since OR approved_at>=p_until THEN
  RETURN jsonb_build_object('branchId',p_branch,'state','waiting','reason','ROLLOUT_WINDOW_CLOSED');
 END IF;
 SELECT * INTO lease FROM private.stock_history_cutover_leases WHERE store_id=p_branch AND automatic_rollout_since=p_since;
 IF FOUND THEN
  IF gate.active_id IS DISTINCT FROM lease.id OR lease.released_at IS NOT NULL OR lease.expired_write_at IS NOT NULL
   OR lease.armed_at IS NOT NULL OR approved_at>=lease.expires_at OR lease.expires_at>p_until
  THEN RETURN jsonb_build_object('branchId',p_branch,'state','waiting','reason','ROLLOUT_LEASE_ENDED'); END IF;
  IF (lease.witness_id,lease.witness_subject,lease.witness_terminal) IS DISTINCT FROM (actor,p_subject,p_terminal) THEN
   RETURN jsonb_build_object('branchId',p_branch,'state','waiting','reason','ROLLOUT_ORIGINAL_ADMIN_REQUIRED');
  END IF;
  PERFORM private.stock_history_cutover_roster(p_branch);
  RETURN jsonb_build_object('branchId',p_branch,'state','draining','stocktakeId',lease.id);
 END IF;
 IF approved_at+interval '5 minutes'>p_until THEN
  RETURN jsonb_build_object('branchId',p_branch,'state','waiting','reason','ROLLOUT_WINDOW_CLOSED');
 END IF;
 IF EXISTS(SELECT 1 FROM private.stock_history_cutover_leases l
   WHERE l.id=gate.active_id AND l.released_at IS NULL AND l.expired_write_at IS NULL AND approved_at<l.expires_at) THEN
  RETURN jsonb_build_object('branchId',p_branch,'state','waiting','reason','ROLLOUT_CUTOVER_BUSY');
 END IF;
 readiness:=public.pos_stock_history_rollout_readiness(p_subject,p_terminal,p_project,p_branch);
 IF readiness->>'writers'<>'1' OR readiness->>'confirmed'<>'1'
  OR NOT (readiness->'reasons' <@ '["UNVALIDATED_STOCK_EFFECTS"]'::jsonb) THEN
  RETURN jsonb_build_object('branchId',p_branch,'state','waiting','reason','ROLLOUT_WRITERS_PENDING');
 END IF;
 prepared:=public.pos_stock_history_prepare_stocktake_pause(p_subject,p_terminal,p_project,p_branch,gen_random_uuid());
 IF (prepared->>'leaseExpiresAt')::timestamptz>p_until THEN RAISE EXCEPTION 'STOCK_CUTOVER_WINDOW_CLOSED'; END IF;
 UPDATE private.stock_history_cutover_leases SET automatic_rollout_since=p_since WHERE id=(prepared->>'stocktakeId')::uuid;
 RETURN jsonb_build_object('branchId',p_branch,'state','draining','stocktakeId',prepared->'stocktakeId');
END $fn$;

CREATE OR REPLACE FUNCTION public.pos_stock_history_finish_automatic_rollout(
 p_subject text,p_terminal text,p_project text,p_branch text,p_id uuid,p_since timestamptz,p_until timestamptz,p_proofs jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 opening jsonb;
BEGIN
 PERFORM private.stock_history_stocktake_authorize(p_subject,p_terminal,p_branch);
 IF NOT EXISTS(SELECT 1 FROM private.stock_history_cutover_leases
   WHERE id=p_id AND store_id=p_branch AND automatic_rollout_since=p_since AND expires_at<=p_until
    AND (released_at IS NOT NULL OR clock_timestamp()<p_until))
 THEN RAISE EXCEPTION 'STOCK_CUTOVER_LEASE_CLOSED'; END IF;
 opening:=public.pos_stock_history_activate_rollout(p_subject,p_terminal,p_project,p_branch,p_id,p_proofs);
 PERFORM public.pos_stock_history_release_stocktake_pause(p_subject,p_terminal,p_project,p_branch,p_id);
 RETURN opening;
END $fn$;

CREATE OR REPLACE FUNCTION public.pos_stock_history_rollout_progress(
 p_actor text,p_terminal text,p_project text,p_branch text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 opening public.stock_history_baselines%ROWTYPE;
BEGIN
 PERFORM private.stock_history_opening_authorize(p_actor,p_terminal,p_branch);
 SELECT * INTO opening FROM public.stock_history_baselines WHERE store_id=p_branch AND verification_state='verified'
  ORDER BY cutoff_ticks DESC,id DESC LIMIT 1;
 IF FOUND THEN
  RETURN jsonb_build_object('branchId',p_branch,'writers',0,'confirmed',0,'reasons','[]'::jsonb,
   'opening',jsonb_build_object('state','verified','cutoff',opening.cutoff_at_raw,
   'kind',CASE WHEN opening.opening_kind='system_snapshot' AND opening.terminal_watermarks->>'kind'='fenced_rollout_snapshot'
    THEN 'database_reconciled' ELSE 'verified_opening' END));
 END IF;
 IF EXISTS(SELECT 1 FROM private.stock_history_cutover_scope g JOIN private.stock_history_cutover_leases l ON l.id=g.active_id
  WHERE g.store_id=p_branch AND g.project_origin=p_project AND g.retired_at IS NULL AND l.automatic_rollout_since IS NOT NULL
   AND l.released_at IS NULL AND l.expired_write_at IS NULL AND l.expires_at>statement_timestamp()) THEN
  RETURN jsonb_build_object('branchId',p_branch,'writers',1,'confirmed',0,'reasons','[]'::jsonb,
   'opening',jsonb_build_object('state','draining'));
 END IF;
 RETURN public.pos_stock_history_rollout_readiness(p_actor,p_terminal,p_project,p_branch);
END $fn$;

REVOKE ALL ON FUNCTION public.pos_stock_history_start_automatic_rollout(text,text,text,text,uuid,timestamptz,timestamptz)
 FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.pos_stock_history_finish_automatic_rollout(text,text,text,text,uuid,timestamptz,timestamptz,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pos_stock_history_start_automatic_rollout(text,text,text,text,uuid,timestamptz,timestamptz)
 TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_stock_history_finish_automatic_rollout(text,text,text,text,uuid,timestamptz,timestamptz,jsonb)
 TO service_role;
REVOKE ALL ON FUNCTION public.pos_stock_history_rollout_progress(text,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pos_stock_history_rollout_progress(text,text,text,text) TO service_role;
