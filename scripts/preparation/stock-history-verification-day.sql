-- The migration runner owns the transaction. Install a service-only read;
-- this does not change stock, ledger coverage, or any existing routine.
CREATE FUNCTION public.pos_stock_history_verification_day(
 p_actor text,p_terminal text,p_branch text,p_day text,p_zone text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 observed_at timestamptz;
 observed_day text;
 selected_range jsonb;
 cutoff text;
BEGIN
 PERFORM private.stock_history_authorize_read(p_actor,p_terminal,p_branch,false);
 IF p_day IS NULL OR p_day COLLATE "C" !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    OR p_zone IS NULL OR length(p_zone) NOT BETWEEN 1 AND 100 THEN
  RAISE EXCEPTION 'STOCK_HISTORY_PERIOD_INVALID';
 END IF;
 observed_at:=clock_timestamp();
 observed_day:=to_char(observed_at AT TIME ZONE p_zone,'YYYY-MM-DD');
 IF p_day=observed_day THEN
  cutoff:=to_char(observed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US')||'0Z';
 ELSE
  selected_range:=private.stock_history_calendar_day(p_day,p_zone);
  IF p_day COLLATE "C" < observed_day COLLATE "C" THEN
   cutoff:=to_char(((selected_range->>'endExclusive')::timestamptz-interval '1 microsecond')
    AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US')||'9Z';
  ELSE
   cutoff:=selected_range->>'start';
  END IF;
 END IF;
 RETURN public.pos_stock_history_page(p_actor,p_terminal,p_branch,cutoff,p_zone,NULL,1,NULL,false,NULL);
END $fn$;
REVOKE ALL ON FUNCTION public.pos_stock_history_verification_day(text,text,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pos_stock_history_verification_day(text,text,text,text,text) TO service_role;
