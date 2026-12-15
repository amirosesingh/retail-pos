-- Narrow only completed approval reads. Existing staff and branch policies remain in force.
-- The hosted reader independently verifies named and PIN sessions.
CREATE OR REPLACE FUNCTION private.approval_history_visible(
  p_store text, p_reviewer text, p_requester text
) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $scope$
  SELECT EXISTS (
    SELECT 1 FROM public.app_users AS a
    WHERE a.auth_user_id = (SELECT auth.uid()) AND a.is_active
      AND nullif(btrim(a.user_id), '') IS NOT NULL
      AND (nullif(btrim(a.store_id), '') IS NULL OR a.store_id = p_store)
      AND (a.permissions->'approval_scope:configured' IS DISTINCT FROM 'true'::jsonb
        OR a.permissions->'approval_scope:all' = 'true'::jsonb
        OR a.permissions->('approval_scope:branch:' || p_store) = 'true'::jsonb)
      AND (a.user_id = p_requester OR (
        a.permissions->'page:approvals' IS DISTINCT FROM 'false'::jsonb
        AND (a.role::text = 'admin' OR a.role_slug = 'admin' OR a.user_id = p_reviewer)
      ))
  )
$scope$;
REVOKE ALL ON FUNCTION private.approval_history_visible(text,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.approval_history_visible(text,text,text) TO authenticated;

DROP POLICY IF EXISTS "Restrict completed approval log" ON public.authorization_log;
CREATE POLICY "Restrict completed approval log" ON public.authorization_log
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (outcome NOT IN ('approved','rejected')
    OR private.approval_history_visible(store_id, authorized_by, NULL));

DROP POLICY IF EXISTS "Restrict completed approval requests" ON public.authorization_requests;
CREATE POLICY "Restrict completed approval requests" ON public.authorization_requests
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (status = 'pending'
    OR private.approval_history_visible(store_id, decided_by, requested_by));
