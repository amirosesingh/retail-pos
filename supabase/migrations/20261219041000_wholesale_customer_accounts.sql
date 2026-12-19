-- Customer accounts are branch-owned. Do not attach historical invoices by name.
CREATE TABLE pos_wholesale.customers (
 id uuid PRIMARY KEY, source text NOT NULL, name text NOT NULL CHECK(length(name) BETWEEN 1 AND 180),
 phone text NOT NULL CHECK(length(phone)<=60), address text NOT NULL CHECK(length(address)<=500),
 creator uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE pos_wholesale.customers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pos_wholesale.customers FROM PUBLIC,anon,authenticated,service_role;
CREATE UNIQUE INDEX wholesale_distinct_customer ON pos_wholesale.customers(source,lower(name),phone);
CREATE INDEX wholesale_customer_search ON pos_wholesale.customers(source,name,id);
CREATE TABLE pos_wholesale.invoice_terms (
 invoice_id uuid PRIMARY KEY REFERENCES pos_wholesale.invoices(id), customer_id uuid REFERENCES pos_wholesale.customers(id),
 terms text NOT NULL CHECK(terms IN ('credit','delivery','now')), CHECK(terms='now' OR customer_id IS NOT NULL)
);
ALTER TABLE pos_wholesale.invoice_terms ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pos_wholesale.invoice_terms FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX wholesale_customer_statement ON pos_wholesale.invoice_terms(customer_id,invoice_id);

CREATE FUNCTION pos_wholesale.customer_summary(c pos_wholesale.customers) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$
 SELECT jsonb_build_object('id',c.id,'source',c.source,'name',c.name,'phone',c.phone,'address',c.address,
 'open',count(*) FILTER(WHERE b.due>0),'outstanding',coalesce(sum(b.due),0))
 FROM pos_wholesale.invoice_terms t JOIN pos_wholesale.balances b ON b.id=t.invoice_id
 WHERE t.customer_id=c.id AND b.source=c.source
$fn$;
REVOKE ALL ON FUNCTION pos_wholesale.customer_summary(pos_wholesale.customers) FROM PUBLIC,anon,authenticated,service_role;

-- The original reader continues to serve historical, linked and native invoices.
CREATE OR REPLACE FUNCTION pos_wholesale.paper(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$
 SELECT i.snapshot || jsonb_build_object('collections',coalesce((
    SELECT jsonb_agg(c.detail ORDER BY c.received,c.id) FROM pos_wholesale.collections c WHERE c.invoice_id=i.id
  ),'[]')) || CASE WHEN t.invoice_id IS NULL THEN '{}'::jsonb ELSE
    jsonb_strip_nulls(jsonb_build_object('customerId',t.customer_id,'terms',t.terms)) END
 FROM pos_wholesale.invoices i LEFT JOIN pos_wholesale.invoice_terms t ON t.invoice_id=i.id WHERE i.id=p_id
$fn$;
REVOKE ALL ON FUNCTION pos_wholesale.paper(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.pos_wholesale_accounts_v1(p_actor uuid,p_scope text,p_command jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE
 site text:=p_command->>'source'; action_name text:=p_command->>'action';
 account uuid:=(p_command->>'customerId')::uuid; op uuid:=(p_command->>'operationId')::uuid;
 terms_name text:=p_command->>'terms'; start_at int:=(p_command->>'offset')::int;
 search_term text:=lower(btrim(p_command->>'query'));
 customer_row pos_wholesale.customers; prior pos_wholesale.invoice_terms; payload jsonb; docs jsonb;
BEGIN
 IF (p_scope IS NOT NULL AND p_scope IS DISTINCT FROM site) OR site IS NULL THEN
   RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501';
 END IF;
 PERFORM 1 FROM public.app_users a WHERE a.id=p_actor AND a.is_active
   AND (a.role::text='admin' OR a.role_slug='admin')
   AND (nullif(a.store_id,'') IS NULL OR a.store_id=site) FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public.stores s WHERE s.id=site AND s.is_active AND s.archived_at IS NULL AND s.deleted_at IS NULL FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Wholesale · Check the dispatch location.'; END IF;

 IF action_name='customer' AND op IS NOT NULL THEN
   PERFORM pg_advisory_xact_lock(hashtextextended(op::text,409));
   SELECT * INTO customer_row FROM pos_wholesale.customers WHERE id=op;
   IF FOUND THEN
     IF customer_row.creator<>p_actor OR customer_row.source<>site OR customer_row.name IS DISTINCT FROM btrim(p_command->>'name')
       OR customer_row.phone IS DISTINCT FROM btrim(p_command->>'phone') OR customer_row.address IS DISTINCT FROM btrim(p_command->>'address')
       THEN RAISE EXCEPTION 'Wholesale · Different customer already saved.'; END IF;
   ELSE
     INSERT INTO pos_wholesale.customers(id,source,name,phone,address,creator)
       VALUES(op,site,btrim(p_command->>'name'),btrim(p_command->>'phone'),btrim(p_command->>'address'),p_actor)
       ON CONFLICT DO NOTHING RETURNING * INTO customer_row;
     IF NOT FOUND THEN RAISE EXCEPTION 'Wholesale · Account already exists. Search by customer or phone.'; END IF;
   END IF;
   RETURN jsonb_build_object('result',pos_wholesale.customer_summary(customer_row));
 ELSIF action_name='customers' AND start_at BETWEEN 0 AND 1000000 AND length(search_term)<=120 THEN
   SELECT coalesce(jsonb_agg(x.summary ORDER BY x.name,x.id),'[]') INTO payload FROM (
     SELECT c.name,c.id,pos_wholesale.customer_summary(c) summary FROM pos_wholesale.customers c
     WHERE c.source=site AND strpos(lower(c.name||' '||c.phone),search_term)>0
     ORDER BY c.name,c.id LIMIT 21 OFFSET start_at) x;
   RETURN jsonb_build_object('result',payload);
 END IF;
 IF account IS NOT NULL THEN
   SELECT * INTO customer_row FROM pos_wholesale.customers WHERE id=account AND source=site FOR SHARE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Wholesale · Choose a customer at this location.'; END IF;
 END IF;
 IF action_name='statement' AND account IS NOT NULL AND start_at BETWEEN 0 AND 1000000 THEN
   SELECT coalesce(jsonb_agg(pos_wholesale.paper(x.id) ORDER BY x.issued DESC,x.id),'[]') INTO docs
   FROM (SELECT i.id,i.issued FROM pos_wholesale.invoice_terms t JOIN pos_wholesale.invoices i ON i.id=t.invoice_id
     WHERE t.customer_id=account AND i.source=site ORDER BY i.issued DESC,i.id LIMIT 21 OFFSET start_at) x;
   RETURN jsonb_build_object('result',jsonb_build_object('customer',pos_wholesale.customer_summary(customer_row),'documents',docs));
 END IF;
 IF action_name IS DISTINCT FROM 'accountIssue' OR op IS NULL OR p_command ? 'shipmentId' OR p_command ? 'offline'
   OR p_command->>'mode' IS DISTINCT FROM 'wholesale'
   OR coalesce(terms_name,'') NOT IN ('credit','delivery','now') OR (account IS NULL AND terms_name<>'now')
   OR (account IS NOT NULL AND customer_row.name IS DISTINCT FROM (p_command->>'customer'))
   THEN RAISE EXCEPTION 'Wholesale · Check the invoice terms and customer.'; END IF;
 -- The existing writer owns stock, receipts, exact replay and cash/card validation.
 payload:=pos_wholesale.process(p_actor,p_scope,p_command||'{"action":"issue"}'::jsonb,NULL)->'result';
 IF terms_name='now' AND coalesce((p_command->'payment'->>'amount')::bigint,0) IS DISTINCT FROM (payload->>'total')::numeric
    THEN RAISE EXCEPTION 'Wholesale · Pay in full or choose credit or payment on delivery.'; END IF;
 INSERT INTO pos_wholesale.invoice_terms VALUES(op,account,terms_name) ON CONFLICT DO NOTHING;
 SELECT * INTO STRICT prior FROM pos_wholesale.invoice_terms WHERE invoice_id=op;
 IF prior.customer_id IS DISTINCT FROM account OR prior.terms IS DISTINCT FROM terms_name
    THEN RAISE EXCEPTION 'Wholesale · Original invoice terms differ.'; END IF;
 RETURN jsonb_build_object('result',payload||jsonb_strip_nulls(jsonb_build_object('customerId',account,'terms',terms_name)));
END $fn$;
REVOKE ALL ON FUNCTION public.pos_wholesale_accounts_v1(uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pos_wholesale_accounts_v1(uuid,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';
