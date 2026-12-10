INSERT INTO sf_private.pilot_admissions(id,auth_user_id,expires_at,config_version) VALUES
 ('10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001',now()+interval '1 year','local-fixture-v1'),
 ('10000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000002',now()+interval '1 year','local-fixture-v1')
ON CONFLICT DO NOTHING;
