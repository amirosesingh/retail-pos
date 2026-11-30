-- Owner-executed read limited to Auth identities already referenced by the POS.
CREATE OR REPLACE FUNCTION public.staff_auth_identity_status(p_auth_user_ids uuid[])
RETURNS TABLE(auth_user_id uuid, present boolean, last_sign_in_at timestamptz, email_confirmed boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $staff_auth_identity_status$
  SELECT requested.auth_user_id,
         identity.id IS NOT NULL,
         identity.last_sign_in_at,
         CASE WHEN identity.id IS NOT NULL THEN identity.email_confirmed_at IS NOT NULL END
  FROM (
    SELECT DISTINCT input.auth_user_id
    FROM pg_catalog.unnest(p_auth_user_ids[1:100]) AS input(auth_user_id)
    WHERE input.auth_user_id IS NOT NULL
  ) AS requested
  LEFT JOIN auth.users AS identity ON identity.id = requested.auth_user_id
  WHERE EXISTS (
    SELECT 1
    FROM public.app_users AS profile
    WHERE profile.auth_user_id = requested.auth_user_id
  );
$staff_auth_identity_status$;

REVOKE ALL ON FUNCTION public.staff_auth_identity_status(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.staff_auth_identity_status(uuid[]) TO service_role;
COMMENT ON FUNCTION public.staff_auth_identity_status(uuid[]) IS
  'Service-only read for the authorized staff grid. Returns sign-in metadata for up to 100 exact linked POS Auth IDs. No writes.';

NOTIFY pgrst, 'reload schema';
