DO $source_guard$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid='public.stock_transfers_enforce_lifecycle()'::regprocedure AND p.prosecdef AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(replace(p.prosrc,chr(13),''),'UTF8')),'hex')='78a16fa8640d10c42ff042530b3a0b39ae28c599e6fc8c6f9ecf263963fd3d06') THEN RAISE EXCEPTION 'Transfer lifecycle source changed; review exact patch'; END IF;
END $source_guard$;
-- Review draft: no hosted application. Direct outgoing transfer release only.
-- Private immutable evidence; ordinary request/approval/dispatch guards stay in force.
CREATE TABLE private.direct_transfer_releases (
 transfer_id uuid PRIMARY KEY REFERENCES public.stock_transfers(id) ON DELETE CASCADE,
 from_store_id text NOT NULL, to_store_id text NOT NULL,
 actor_id uuid NOT NULL, actor_label text NOT NULL, confirmed_at timestamptz NOT NULL,
 confirmed_lines jsonb NOT NULL
);
ALTER TABLE private.direct_transfer_releases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.direct_transfer_releases FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.direct_transfer_release_matches(t public.stock_transfers)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
 SELECT EXISTS (SELECT 1 FROM private.direct_transfer_releases e
 WHERE e.transfer_id=t.id AND t.kind='transfer' AND t.source_request_id IS NULL
 AND e.from_store_id=t.from_store_id AND e.to_store_id=t.to_store_id
 AND e.actor_label=t.approved_by AND e.confirmed_at=t.approved_at
 AND e.confirmed_lines=(SELECT jsonb_agg(jsonb_build_object('product_id',i.product_id::text,'qty',i.quantity) ORDER BY i.product_id::text)
 FROM public.stock_transfer_items i WHERE i.transfer_id=t.id)
 AND NOT EXISTS (SELECT 1 FROM public.stock_transfer_items i WHERE i.transfer_id=t.id AND i.quantity_approved IS DISTINCT FROM i.quantity))
$fn$;
REVOKE ALL ON FUNCTION private.direct_transfer_release_matches(public.stock_transfers) FROM PUBLIC, anon, authenticated, service_role;

-- Change exactly the relevant existing lifecycle guards, preserving unrelated transitions.
DO $rewrite$
DECLARE d text; old text; next text;
BEGIN
 SELECT pg_get_functiondef('public.stock_transfers_enforce_lifecycle()'::regprocedure) INTO d;
 old := '  v_cross boolean;'; next := old || E'\n  v_direct_release boolean := false;';
 IF length(d)-length(replace(d,old,''))<>length(old) THEN RAISE EXCEPTION 'Transfer declaration changed'; END IF;
 d:=replace(d,old,next);
 old := '  v_cross := public.is_cross_group_transfer(NEW.from_store_id, NEW.to_store_id);';
 next:=old || E'\n  v_direct_release := private.direct_transfer_release_matches(NEW);\n  IF NEW.status IN (''approved'', ''dispatched'') AND EXISTS (SELECT 1 FROM private.direct_transfer_releases e WHERE e.transfer_id=NEW.id) AND NOT v_direct_release THEN\n    RAISE EXCEPTION ''Direct transfer confirmation no longer matches'' USING ERRCODE=''insufficient_privilege'';\n  END IF;';
 IF length(d)-length(replace(d,old,''))<>length(old) THEN RAISE EXCEPTION 'Transfer scope guard changed'; END IF;
 d:=replace(d,old,next);
 old:='IF NEW.status IN (''approved'', ''rejected'') AND NOT v_may_approve THEN';
 next:='IF NEW.status IN (''approved'', ''rejected'') AND NOT v_may_approve AND NOT (NEW.status=''approved'' AND v_direct_release) THEN';
 IF length(d)-length(replace(d,old,''))<>length(old) THEN RAISE EXCEPTION 'Transfer approval guard changed'; END IF;
 d:=replace(d,old,next);
 old:='IF v_cross AND NEW.status = ''approved'' THEN'; next:='IF v_cross AND NEW.status = ''approved'' AND NOT v_direct_release THEN';
 IF length(d)-length(replace(d,old,''))<>length(old) THEN RAISE EXCEPTION 'Cross-cluster approval guard changed'; END IF;
 d:=replace(d,old,next);
 old:='IF v_cross AND ('; next:='IF v_cross AND NOT v_direct_release AND (';
 IF length(d)-length(replace(d,old,''))<>length(old) THEN RAISE EXCEPTION 'Dispatch evidence guard changed'; END IF;
 d:=replace(d,old,next);
 EXECUTE d;
END $rewrite$;

CREATE FUNCTION public.stock_transfer_confirm_direct(p_transfer_id uuid, p_from_store_id text, p_to_store_id text, p_lines jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE a record; t public.stock_transfers; actual jsonb; proposed jsonb; stamp timestamptz; actor text;
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Verified staff session required' USING ERRCODE='insufficient_privilege'; END IF;
 SELECT * INTO a FROM public.current_app_user();
 IF a.id IS NULL OR NOT COALESCE(a.is_active,false) OR NOT COALESCE(a.role::text='admin' OR (a.permissions->'can_release_transfer_without_approval'='true'::jsonb AND a.permissions->'can_create_transfer'='true'::jsonb AND a.permissions->'page:transfers' IS DISTINCT FROM 'false'::jsonb),false) THEN
 RAISE EXCEPTION 'Direct transfer confirmation permission required' USING ERRCODE='insufficient_privilege'; END IF;
 SELECT * INTO t FROM public.stock_transfers WHERE id=p_transfer_id FOR UPDATE;
 IF NOT FOUND OR t.kind IS DISTINCT FROM 'transfer' OR t.source_request_id IS NOT NULL OR t.from_store_id IS DISTINCT FROM p_from_store_id OR t.to_store_id IS DISTINCT FROM p_to_store_id OR NOT COALESCE(public.user_has_store_access(t.from_store_id),false) OR t.from_store_id=t.to_store_id THEN
 RAISE EXCEPTION 'Outgoing transfer unavailable or scope changed' USING ERRCODE='insufficient_privilege'; END IF;
 IF NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.id::text=t.from_store_id AND s.is_active AND s.archived_at IS NULL AND s.deleted_at IS NULL) OR NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.id::text=t.to_store_id AND s.is_active AND s.archived_at IS NULL AND s.deleted_at IS NULL) THEN RAISE EXCEPTION 'Transfer location inactive'; END IF;
 IF jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lines)=0 THEN RAISE EXCEPTION 'Confirm complete item quantities'; END IF;
 PERFORM 1 FROM public.stock_transfer_items i WHERE i.transfer_id=t.id FOR UPDATE;
 SELECT jsonb_agg(jsonb_build_object('product_id',i.product_id::text,'qty',i.quantity) ORDER BY i.product_id::text) INTO actual FROM public.stock_transfer_items i WHERE i.transfer_id=t.id;
 SELECT jsonb_agg(jsonb_build_object('product_id',x->>'product_id','qty',x->'qty') ORDER BY x->>'product_id') INTO proposed FROM jsonb_array_elements(p_lines) x;
 IF actual IS NULL OR proposed IS DISTINCT FROM actual OR EXISTS (SELECT 1 FROM public.stock_transfer_items i WHERE i.transfer_id=t.id AND i.quantity<=0) THEN RAISE EXCEPTION 'Transfer lines changed; refresh and confirm again'; END IF;
 IF t.status='approved' AND private.direct_transfer_release_matches(t) THEN RETURN; END IF;
 IF t.status<>'awaiting_approval' THEN RAISE EXCEPTION 'Transfer is not awaiting confirmation'; END IF;
 actor := COALESCE(NULLIF(btrim(a.user_id),''),a.id::text); stamp:=clock_timestamp();
 INSERT INTO private.direct_transfer_releases(transfer_id,from_store_id,to_store_id,actor_id,actor_label,confirmed_at,confirmed_lines)
 VALUES(t.id,t.from_store_id,t.to_store_id,a.id,actor,stamp,actual);
 UPDATE public.stock_transfer_items SET quantity_approved=quantity WHERE transfer_id=t.id;
 UPDATE public.stock_transfers SET status='approved',approved_by=actor,approved_at=stamp WHERE id=t.id;
END $fn$;
REVOKE ALL ON FUNCTION public.stock_transfer_confirm_direct(uuid,text,text,jsonb) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.stock_transfer_confirm_direct(uuid,text,text,jsonb) TO authenticated;
-- A version-capability check keeps older hosted schemas on the normal workflow.
CREATE FUNCTION public.stock_transfer_direct_release_available()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
 SELECT auth.uid() IS NOT NULL AND COALESCE((SELECT a.is_active AND (a.role::text='admin' OR (a.permissions->'can_release_transfer_without_approval'='true'::jsonb AND a.permissions->'can_create_transfer'='true'::jsonb AND a.permissions->'page:transfers' IS DISTINCT FROM 'false'::jsonb)) FROM public.current_app_user() a),false)
$fn$;
REVOKE ALL ON FUNCTION public.stock_transfer_direct_release_available() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.stock_transfer_direct_release_available() TO authenticated;
NOTIFY pgrst, 'reload schema';
