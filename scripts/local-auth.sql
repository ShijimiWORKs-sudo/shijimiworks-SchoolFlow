-- Only scripts/migrate.ts in explicit SF_MODE=local may apply this shim.
CREATE SCHEMA IF NOT EXISTS auth;
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='sf_auth') THEN CREATE ROLE sf_auth NOLOGIN NOBYPASSRLS; END IF;
END $$;
CREATE TABLE IF NOT EXISTS auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz);
CREATE TABLE IF NOT EXISTS auth.sessions(id uuid PRIMARY KEY,user_id uuid REFERENCES auth.users(id),created_at timestamptz NOT NULL DEFAULT now(),not_after timestamptz);
INSERT INTO auth.users VALUES
 ('00000000-0000-4000-8000-000000000001','parent-a@example.invalid',now()),
 ('00000000-0000-4000-8000-000000000002','parent-b@example.invalid',now())
ON CONFLICT DO NOTHING;
CREATE OR REPLACE FUNCTION auth.local_fixture_session(identity text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE uid uuid; sid uuid:=gen_random_uuid();
BEGIN
 uid:=CASE identity WHEN 'parent-a' THEN '00000000-0000-4000-8000-000000000001'::uuid WHEN 'parent-b' THEN '00000000-0000-4000-8000-000000000002'::uuid ELSE NULL END;
 IF uid IS NULL THEN RAISE EXCEPTION 'SF_FORBIDDEN'; END IF;
 IF NOT EXISTS(SELECT FROM auth.users WHERE id=uid) THEN RAISE EXCEPTION 'SF_FORBIDDEN'; END IF;
 INSERT INTO auth.sessions(id,user_id,not_after) VALUES(sid,uid,now()+interval '30 days');
 RETURN jsonb_build_object('userId',uid,'sessionId',sid,'authenticatedAt',now());
END $$;
REVOKE ALL ON FUNCTION auth.local_fixture_session(text) FROM PUBLIC;
GRANT USAGE ON SCHEMA auth TO sf_auth;
GRANT EXECUTE ON FUNCTION auth.local_fixture_session(text) TO sf_auth;
