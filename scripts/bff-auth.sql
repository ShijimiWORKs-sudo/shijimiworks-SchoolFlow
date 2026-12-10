-- Persistent throttle, isolated from business tables. Apply with migration role.
DO $$ BEGIN IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='sf_auth') THEN CREATE ROLE sf_auth NOLOGIN NOBYPASSRLS; END IF; END $$;
CREATE SCHEMA IF NOT EXISTS sf_bff;
REVOKE ALL ON SCHEMA sf_bff FROM PUBLIC;
CREATE TABLE IF NOT EXISTS sf_bff.auth_limits(key_hash text PRIMARY KEY,window_start timestamptz NOT NULL,count integer NOT NULL);
CREATE OR REPLACE FUNCTION sf_bff.throttle(key_hash text,max_count integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE n integer;
BEGIN
 IF length(key_hash)<>64 OR max_count NOT BETWEEN 1 AND 30 THEN RETURN false; END IF;
 DELETE FROM sf_bff.auth_limits WHERE window_start<now()-interval '1 hour';
 INSERT INTO sf_bff.auth_limits AS t VALUES(key_hash,now(),1)
 ON CONFLICT ON CONSTRAINT auth_limits_pkey DO UPDATE SET
 count=CASE WHEN t.window_start<now()-interval '10 minutes' THEN 1 ELSE t.count+1 END,
 window_start=CASE WHEN t.window_start<now()-interval '10 minutes' THEN now() ELSE t.window_start END
 RETURNING count INTO n;
 RETURN n<=max_count;
END $$;
REVOKE ALL ON FUNCTION sf_bff.throttle(text,integer) FROM PUBLIC;
GRANT USAGE ON SCHEMA sf_bff TO sf_auth;
GRANT EXECUTE ON FUNCTION sf_bff.throttle(text,integer) TO sf_auth;
