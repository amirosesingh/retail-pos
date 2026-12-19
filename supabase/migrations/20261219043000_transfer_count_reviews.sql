-- The current receive writer still owns stock, catalogue adoption, stock
-- history and feed publication. A count and its notification commit with it.
CREATE TABLE private.transfer_counts (
 transfer_id uuid PRIMARY KEY REFERENCES public.stock_transfers(id),
 sender text NOT NULL, receiver text NOT NULL, operator_id uuid NOT NULL,
 input jsonb NOT NULL, receipt jsonb NOT NULL, difference boolean NOT NULL,
 submitted timestamptz NOT NULL DEFAULT now(), resolution jsonb,
 resolved_by uuid, resolved_at timestamptz,
 CHECK ((resolved_at IS NULL AND resolved_by IS NULL AND resolution IS NULL) OR
        (difference AND resolved_at IS NOT NULL AND resolved_by IS NOT NULL AND resolution IS NOT NULL))
);
CREATE INDEX transfer_count_queue ON private.transfer_counts(sender,submitted,transfer_id)
  WHERE difference AND resolved_at IS NULL;
ALTER TABLE private.transfer_counts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.transfer_counts FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.pos_transfer_count_v1(p_actor uuid,p_scope text,p_command jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE
 staff public.app_users; tr public.stock_transfers; saved private.transfer_counts;
 admin boolean; review boolean; receiving boolean; bound text; tid uuid:=(p_command->>'id')::uuid;
 action_name text:=p_command->>'action'; raw jsonb:=p_command->'lines'; entered jsonb; details jsonb;
 input_note text:=btrim(coalesce(p_command->>'note','')); sent int; actual int; credit int;
 missing bigint:=0; extra bigint:=0; credited bigint:=0; mismatch boolean; item record;
 label text; result jsonb; actor_name text; decision text:=p_command->>'decision';
BEGIN
 SELECT * INTO staff FROM public.app_users WHERE id=p_actor AND is_active FOR SHARE;
 IF NOT FOUND OR (nullif(staff.store_id,'') IS NOT NULL AND p_scope IS NOT NULL AND staff.store_id<>p_scope)
   THEN RAISE EXCEPTION 'Invalid staff scope' USING ERRCODE='42501'; END IF;
 bound:=coalesce(p_scope,nullif(staff.store_id,''));
 admin:=coalesce(staff.role::text='admin' OR staff.role_slug='admin',false);
 review:=admin OR coalesce(staff.permissions->'can_approve_transfer'='true'::jsonb
   AND staff.permissions->'page:transfers' IS DISTINCT FROM 'false'::jsonb,false);
 receiving:=admin OR coalesce(staff.permissions->'can_receive_transfer'='true'::jsonb
   AND (staff.permissions->'page:receiving' IS DISTINCT FROM 'false'::jsonb
     OR staff.permissions->'page:transfers' IS DISTINCT FROM 'false'::jsonb),false);
 IF bound IS NULL AND NOT admin AND NOT coalesce(staff.role::text='manager' OR staff.role_slug='supervisor',false)
   THEN RAISE EXCEPTION 'Choose an authorized location' USING ERRCODE='42501'; END IF;
 actor_name:=coalesce(nullif(btrim(staff.full_name),''),staff.user_id);
 IF action_name='open' AND review THEN
   SELECT coalesce(jsonb_agg(x.info ORDER BY x.submitted,x.transfer_id),'[]') INTO result FROM (
     SELECT c.transfer_id,c.submitted, c.receipt-'lines' AS info FROM private.transfer_counts c
     WHERE c.difference AND c.resolved_at IS NULL AND (c.sender=bound OR bound IS NULL)
     ORDER BY c.submitted,c.transfer_id LIMIT 51 OFFSET least(1000000,greatest(0,(p_command->>'offset')::integer))) x;
   RETURN result;
 END IF;
 -- A new destination catalogue can lack these items until verification.
 -- Supply identification only for a delivery this receiver may count.
 IF action_name='labels' THEN
   SELECT * INTO tr FROM public.stock_transfers WHERE id=tid AND (bound IS NULL OR to_store_id=bound);
   IF NOT FOUND OR NOT receiving OR tr.kind IS DISTINCT FROM 'transfer' OR tr.status NOT IN ('dispatched','received')
     THEN RAISE EXCEPTION 'Receiving permission required' USING ERRCODE='42501'; END IF;
   SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'barcode',p.barcode,'sku',p.sku)
     ORDER BY p.id),'[]') INTO result FROM public.stock_transfer_items i
     JOIN public.products p ON p.id=i.product_id WHERE i.transfer_id=tid;
   RETURN result;
 END IF;
 IF action_name='submit' THEN
   SELECT * INTO tr FROM public.stock_transfers WHERE id=tid AND (bound IS NULL OR to_store_id=bound) FOR UPDATE;
   IF NOT FOUND OR NOT receiving OR tr.kind IS DISTINCT FROM 'transfer'
     THEN RAISE EXCEPTION 'Receiving permission required' USING ERRCODE='42501'; END IF;
   SELECT * INTO saved FROM private.transfer_counts WHERE transfer_id=tid;
   IF FOUND THEN
     IF saved.operator_id<>p_actor OR saved.input IS DISTINCT FROM p_command
       THEN RAISE EXCEPTION 'Count already submitted. Reopen the delivery.'; END IF;
     RETURN saved.receipt;
   END IF;
   IF tr.status IS DISTINCT FROM 'received' OR tr.posted_at IS NOT NULL OR length(input_note)>500
     OR jsonb_typeof(raw) IS DISTINCT FROM 'array' OR jsonb_array_length(raw)=0
     THEN RAISE EXCEPTION 'Check arrival and count'; END IF;
   PERFORM 1 FROM public.stock_transfer_items WHERE transfer_id=tid FOR UPDATE;
   IF (SELECT count(*) FROM public.stock_transfer_items WHERE transfer_id=tid)<>jsonb_array_length(raw)
     OR (SELECT count(DISTINCT product_id) FROM public.stock_transfer_items WHERE transfer_id=tid)<>jsonb_array_length(raw)
     OR (SELECT count(DISTINCT v->>'productId') FROM jsonb_array_elements(raw) v)<>jsonb_array_length(raw)
     THEN RAISE EXCEPTION 'Count every product once'; END IF;
   PERFORM 1 FROM public.products p JOIN public.stock_transfer_items i ON p.id=i.product_id
     WHERE i.transfer_id=tid ORDER BY p.id FOR UPDATE OF p;
   IF (SELECT count(*) FROM public.products p JOIN public.stock_transfer_items i ON p.id=i.product_id
       WHERE i.transfer_id=tid)<>jsonb_array_length(raw) THEN RAISE EXCEPTION 'Product no longer available'; END IF;
   details:='[]'; entered:='[]';
   FOR item IN SELECT i.*,p.name AS saved_name,v->'qty' AS counted FROM public.stock_transfer_items i
      JOIN public.products p ON p.id=i.product_id
      LEFT JOIN jsonb_array_elements(raw) v ON v->>'productId'=i.product_id::text
      WHERE i.transfer_id=tid ORDER BY i.product_id LOOP
     IF jsonb_typeof(item.counted) IS DISTINCT FROM 'number' OR item.counted::text !~ '^(0|[1-9][0-9]{0,9})$'
        OR item.quantity_dispatched IS NULL OR item.quantity_dispatched<0
        THEN RAISE EXCEPTION 'Count every line using whole units'; END IF;
     actual:=item.counted::text::int; sent:=item.quantity_dispatched; credit:=least(sent,actual);
     missing:=missing+greatest(sent-actual,0); extra:=extra+greatest(actual-sent,0); credited:=credited+credit;
     entered:=entered||jsonb_build_array(jsonb_build_object('product_id',item.product_id,'qty',credit));
     details:=details||jsonb_build_array(jsonb_build_object('id',item.product_id,'sent',sent,'counted',actual,
       'posted',credit,'name',coalesce(nullif(item.saved_name,''),item.product_id::text)));
   END LOOP;
   mismatch:=extra>0 OR missing>0;
   PERFORM public.stock_transfer_receive_for_staff(tid,staff.user_id,tr.to_store_id,'verify',entered,
     CASE WHEN mismatch THEN concat_ws(' · ','Physical count differs. Pending quantity review',nullif(input_note,'')) ELSE nullif(input_note,'') END);
   IF NOT EXISTS(SELECT 1 FROM public.stock_transfers WHERE id=tid AND posted_at IS NOT NULL) OR EXISTS (
       SELECT 1 FROM public.stock_transfer_items i JOIN jsonb_array_elements(entered) x ON x->>'product_id'=i.product_id::text
       WHERE i.transfer_id=tid AND i.quantity_verified IS DISTINCT FROM (x->>'qty')::int)
     THEN RAISE EXCEPTION 'Count was not posted'; END IF;
   result:=jsonb_build_object('id',tid,'ref',tr.ref,'from',tr.from_store_id,'to',tr.to_store_id,'at',now(),
     'operator',actor_name,'lines',details,'short',missing,'extra',extra,'posted',credited,'note',input_note);
   INSERT INTO private.transfer_counts(transfer_id,sender,receiver,operator_id,input,receipt,difference)
     VALUES(tid,tr.from_store_id,tr.to_store_id,p_actor,p_command,result,mismatch);
   label:=CASE WHEN mismatch THEN 'Quantity review needed' ELSE 'Count confirmed' END;
   INSERT INTO public.activity_events(event_type,title,message,severity,store_id,entity_type,entity_id,
     actor_name,actor_id,client_event_id,meta)
   VALUES('transfer_received',left(label||' · '||tr.ref,200),
     format('%s posted %s units. Short %s. Extra held %s.',tr.to_store_id,credited,missing,extra),
     CASE WHEN mismatch THEN 'warning' ELSE 'info' END,tr.from_store_id,'stock_transfer',tid::text,
     actor_name,staff.user_id,'count-'||tid::text,
     jsonb_build_object('route','/transfers/'||tid,'audience','sending_branch',
       'audience_roles',jsonb_build_array('admin','warehouse','manager','supervisor'),
       'audience_user_ids',(SELECT coalesce(jsonb_agg(u.user_id),'[]') FROM public.app_users u
          WHERE u.is_active AND ((u.store_id=tr.from_store_id AND u.permissions->'can_approve_transfer'='true'::jsonb)
          OR ((u.role::text='admin' OR u.role_slug='admin') AND (u.store_id=tr.from_store_id OR nullif(u.store_id,'') IS NULL)))),
       'receiving_store_id',tr.to_store_id,'transfer_count',true));
   RETURN result;
 END IF;
 SELECT * INTO saved FROM private.transfer_counts c WHERE c.transfer_id=tid
   AND ((review AND (bound IS NULL OR c.sender=bound))
     OR (action_name='detail' AND receiving AND (bound IS NULL OR c.receiver=bound))) FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF action_name='resolve' THEN
   IF NOT review OR NOT saved.difference OR length(input_note) NOT BETWEEN 3 AND 500 OR
      coalesce(decision,'') NOT IN ('confirmed','returned','documented') OR
      ((saved.receipt->>'extra')::bigint>0 AND decision='confirmed') OR
      (decision='returned' AND ((saved.receipt->>'extra')::bigint=0 OR (saved.receipt->>'short')::bigint>0))
     THEN RAISE EXCEPTION 'Check the resolution and evidence'; END IF;
   IF saved.resolved_at IS NOT NULL THEN
     IF saved.resolved_by<>p_actor OR saved.resolution->'request' IS DISTINCT FROM p_command
       THEN RAISE EXCEPTION 'Already resolved'; END IF;
   ELSE
     UPDATE private.transfer_counts SET resolved_at=now(),resolved_by=p_actor,
       resolution=jsonb_build_object('request',p_command,'operator',actor_name,'at',now())
       WHERE transfer_id=tid RETURNING * INTO saved;
   END IF;
 ELSIF action_name IS DISTINCT FROM 'detail' THEN RAISE EXCEPTION 'Invalid action'; END IF;
 RETURN saved.receipt||jsonb_build_object('resolution',saved.resolution,
   'mayResolve',review AND (bound IS NULL OR bound=saved.sender) AND saved.difference AND saved.resolved_at IS NULL);
END $fn$;
REVOKE ALL ON FUNCTION public.pos_transfer_count_v1(uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pos_transfer_count_v1(uuid,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';
