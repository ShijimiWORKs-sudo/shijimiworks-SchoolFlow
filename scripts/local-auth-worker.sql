-- Local synthetic fixture users only. Never apply this Auth shim to Supabase.
CREATE OR REPLACE FUNCTION auth.local_delete_fixture_user(target uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF target NOT IN ('00000000-0000-4000-8000-000000000001'::uuid,'00000000-0000-4000-8000-000000000002'::uuid) THEN
  RAISE EXCEPTION 'SF_NOT_FIXTURE_USER';
 END IF;
 DELETE FROM auth.sessions WHERE user_id=target;
 DELETE FROM auth.users WHERE id=target;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION auth.local_delete_fixture_user(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.local_delete_fixture_user(uuid) TO sf_worker;
GRANT USAGE ON SCHEMA auth TO sf_worker;
