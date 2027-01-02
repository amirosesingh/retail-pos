-- Roll back only the additive incremental reader. Existing catalogue RPC unchanged.
DROP FUNCTION public.pos_catalogue_delta_page(uuid,uuid,integer,boolean,jsonb);
NOTIFY pgrst, 'reload schema';
