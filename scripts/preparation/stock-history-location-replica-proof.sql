-- Read-only extension for the Beta Windows stock history replica.
CREATE OR REPLACE FUNCTION public.pos_stock_history_automation_replica_proof(
 p_project text,p_branch text,p_terminal text,p_snapshot uuid
) RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 replica record;
 through_ticks numeric;
BEGIN
 PERFORM private.stock_history_replica_scope(p_branch,p_terminal);
 SELECT s.coverage_state,s.coverage_through_ticks,s.head_cursor,
   b.source_cursor,a.verified_accepted_through_ticks verified
 INTO replica
 FROM private.stock_history_replica_current c
 JOIN private.stock_history_replica_snapshots s ON (s.id,s.store_id,s.generation,s.source_key)=
  (c.snapshot_id,c.store_id,c.generation,c.source_key)
 JOIN private.stock_history_location_automation a ON (a.store_id,a.baseline_id)=(s.store_id,s.baseline_id)
 JOIN public.stock_history_baselines b ON (b.id,b.store_id)=(s.baseline_id,s.store_id)
 WHERE c.store_id=p_branch AND c.snapshot_id=p_snapshot AND a.project_origin=p_project
  AND b.verification_state='verified' AND a.verified_accepted_through_ticks IS NOT NULL
  AND c.source_key=private.stock_history_replica_source(p_branch);
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF replica.coverage_state='recorded'
  AND replica.verified>=replica.coverage_through_ticks
  AND private.stock_history_automation_writers_confirmed(p_project,p_branch,replica.coverage_through_ticks)
 THEN
  through_ticks:=replica.coverage_through_ticks;
 ELSIF replica.coverage_state='complete' AND replica.head_cursor=replica.source_cursor THEN
  through_ticks:=private.stock_history_automation_quiet_through(p_project,p_branch,statement_timestamp());
  IF through_ticks IS NULL THEN RETURN NULL; END IF;
  through_ticks:=least(replica.verified,through_ticks);
  IF through_ticks<=replica.coverage_through_ticks THEN RETURN NULL; END IF;
 END IF;
 RETURN trunc(through_ticks)::text;
END $fn$;
REVOKE ALL ON FUNCTION public.pos_stock_history_automation_replica_proof(text,text,text,uuid)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pos_stock_history_automation_replica_proof(text,text,text,uuid) TO service_role;
