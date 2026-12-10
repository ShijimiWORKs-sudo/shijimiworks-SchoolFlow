-- SchoolFlow P0 reviewed command boundary. Apply after 0001 with a migration administrator.
BEGIN;
CREATE TABLE sf_private.pilot_admissions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), auth_user_id uuid NOT NULL UNIQUE,
 expires_at timestamptz NOT NULL, config_version text NOT NULL, claimed_at timestamptz
);
CREATE TABLE sf_private.runtime_settings (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 provider_config_version text NOT NULL, price_config_version text NOT NULL,
 estimate_per_page_micros bigint NOT NULL CHECK(estimate_per_page_micros>0),
 daily_attempt_limit int NOT NULL DEFAULT 20 CHECK(daily_attempt_limit BETWEEN 1 AND 1000),
 budget_micros bigint NOT NULL CHECK(budget_micros>=0)
);
-- Configuration is deliberately not seeded by migrations. Operator must provision it.
CREATE TABLE sf_private.recent_proofs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES sf.profiles,
 session_id uuid NOT NULL, purpose text NOT NULL, target_id uuid NOT NULL,
 expires_at timestamptz NOT NULL, used_request_key uuid
);
CREATE TABLE sf_private.analytics_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES sf.profiles,
 event text NOT NULL CHECK(event IN ('import_started','review_opened','item_confirmed','calendar_handoff')),
 created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL DEFAULT now()+interval '90 days'
);
ALTER TABLE sf.documents ADD COLUMN selected_pages jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(selected_pages)='array' AND jsonb_array_length(selected_pages)<=5);
ALTER TABLE sf.extraction_jobs ADD COLUMN requested_session_id uuid NOT NULL;
ALTER TABLE sf.extraction_jobs ADD COLUMN external_started boolean NOT NULL DEFAULT false;
ALTER TABLE sf.extraction_jobs ADD COLUMN reanalysis_free boolean NOT NULL DEFAULT false;
ALTER TABLE sf.action_items ADD COLUMN calendar_uid uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE sf.action_items ADD COLUMN initial_payload_hash bytea;
GRANT SELECT(id,email_confirmed_at) ON auth.users TO sf_ops;
GRANT SELECT(not_after) ON auth.sessions TO sf_ops;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['pilot_admissions','runtime_settings','recent_proofs','analytics_events'] LOOP
  EXECUTE format('ALTER TABLE sf_private.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE sf_private.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY ops_internal ON sf_private.%I TO sf_ops USING(true) WITH CHECK(true)',t);
 END LOOP;
END $$;
CREATE FUNCTION sf_private.reserve_cost(j uuid,n int) RETURNS boolean LANGUAGE plpgsql SET search_path='' AS $$
DECLARE config sf_private.runtime_settings; budget sf.service_budgets; job sf.extraction_jobs; pages int; estimate bigint; month_start date;
BEGIN
 SELECT * INTO config FROM sf_private.runtime_settings WHERE singleton;
 IF NOT FOUND THEN RAISE EXCEPTION 'SF_CONFIG_REQUIRED'; END IF;
 SELECT * INTO job FROM sf.extraction_jobs WHERE id=j;
 SELECT selected_page_count INTO pages FROM sf.documents WHERE id=job.document_id;
 estimate:=config.estimate_per_page_micros*pages;
 month_start:=date_trunc('month',now() AT TIME ZONE 'Asia/Tokyo')::date;
 INSERT INTO sf.service_budgets(period_start,period_end,budget_micros) VALUES(month_start,(month_start+interval '1 month')::date,config.budget_micros) ON CONFLICT(period_start) DO NOTHING;
 SELECT * INTO budget FROM sf.service_budgets WHERE period_start=month_start FOR UPDATE;
 IF NOT budget.ai_enabled OR budget.spent_micros+budget.reserved_micros+estimate>budget.budget_micros THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM sf.cost_reservations WHERE job_id=j AND attempt_no=n AND state IN ('reserved','unknown','settled')) THEN RETURN true; END IF;
 INSERT INTO sf.cost_reservations(household_id,job_id,budget_id,attempt_no,estimated_micros,price_configuration_version,metadata)
 VALUES(job.household_id,j,budget.id,n,estimate,config.price_config_version,jsonb_build_object('pages',pages,'provider_config_version',config.provider_config_version));
 UPDATE sf.service_budgets SET reserved_micros=reserved_micros+estimate WHERE id=budget.id;
 PERFORM sf_private.budget_signal(budget.id);
 RETURN true;
END $$;
CREATE FUNCTION sf_private.request_extraction(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE d sf.documents; c sf.consents; config sf_private.runtime_settings; period sf.usage_periods; j sf.extraction_jobs; r jsonb; units int:=1; pages int; me sf.household_memberships; hh sf.households; free_retry boolean:=false;
BEGIN
 d:=sf_private.require_document((p->>'document_id')::uuid); r:=sf_private.idem_get('request_extraction',p);
 IF r IS NOT NULL THEN SELECT * INTO j FROM sf.extraction_jobs WHERE id=(r->>'id')::uuid; RETURN to_jsonb(j); END IF;
 SELECT * INTO j FROM sf.extraction_jobs WHERE requested_by=sf_private.actor_id() AND household_id=d.household_id AND request_key=(p->>'request_key')::uuid;
 IF FOUND THEN
  IF j.document_id<>d.id THEN RAISE EXCEPTION 'SF_IDEMPOTENCY_CONFLICT'; END IF;
  RETURN to_jsonb(j);
 END IF;
 PERFORM sf_private.expect_version(d.version,p->'expected_version');
 IF d.state NOT IN ('ready','failed','cancelled','review_required','confirmed') THEN RAISE EXCEPTION 'SF_INVALID_STATE'; END IF;
 SELECT * INTO config FROM sf_private.runtime_settings WHERE singleton;
 IF NOT FOUND THEN RAISE EXCEPTION 'SF_CONFIG_REQUIRED'; END IF;
 SELECT * INTO c FROM sf.consents WHERE user_id=sf_private.actor_id() AND purpose='ai_processing' AND accepted AND provider_config_version=config.provider_config_version;
 IF NOT FOUND THEN RAISE EXCEPTION 'SF_CONSENT_REQUIRED'; END IF;
 IF (SELECT count(*) FROM sf.extraction_jobs WHERE household_id=d.household_id AND state IN ('queued','running','retry_wait'))>=2 THEN RAISE EXCEPTION 'SF_LIMIT_JOBS'; END IF;
 SELECT * INTO period FROM sf.usage_periods WHERE household_id=d.household_id AND starts_at<=now() AND ends_at>now() ORDER BY starts_at DESC LIMIT 1 FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SF_LIMIT_PERIOD_EXPIRED'; END IF;
 pages:=d.selected_page_count; IF pages IS NULL OR pages NOT BETWEEN 1 AND 5 THEN RAISE EXCEPTION 'SF_PAGE_SELECTION_REQUIRED'; END IF;
 IF d.current_generation>0 AND d.manual_reanalysis_count=0 THEN units:=0; pages:=0; free_retry:=true;
 ELSIF d.current_generation>0 AND coalesce((p->>'additional_usage_accepted')::boolean,false)=false THEN RAISE EXCEPTION 'SF_ADDITIONAL_USAGE_ACK_REQUIRED'; END IF;
 IF period.consumed_documents+period.reserved_documents+units>period.allowance_documents OR period.consumed_pages+period.reserved_pages+pages>period.allowance_pages THEN RAISE EXCEPTION 'SF_LIMIT_ALLOWANCE'; END IF;
 SELECT * INTO me FROM sf.household_memberships WHERE household_id=d.household_id AND user_id=sf_private.actor_id();
 SELECT * INTO hh FROM sf.households WHERE id=d.household_id;
 INSERT INTO sf.extraction_jobs(household_id,document_id,requested_by,requested_session_id,request_key,generation,request_kind,captured_document_epoch,captured_household_epoch,captured_membership_epoch,consent_version,captured_consent_version,provider_configuration_version,reanalysis_free)
 VALUES(d.household_id,d.id,sf_private.actor_id(),sf_private.session_id(),(p->>'request_key')::uuid,d.current_generation+1,CASE WHEN d.current_generation=0 THEN 'initial' ELSE 'user_reanalysis' END,d.deletion_epoch,hh.deletion_epoch,me.membership_epoch,c.notice_version,c.version,config.provider_config_version,free_retry) RETURNING * INTO j;
 IF NOT sf_private.reserve_cost(j.id,1) THEN RAISE EXCEPTION 'SF_BUDGET_STOP'; END IF;
 UPDATE sf.documents SET current_generation=j.generation,state='queued' WHERE id=d.id;
 UPDATE sf.usage_periods SET reserved_documents=reserved_documents+units,reserved_pages=reserved_pages+pages WHERE id=period.id;
 INSERT INTO sf.usage_reservations(household_id,period_id,job_id,document_units,page_units) VALUES(d.household_id,period.id,j.id,units,pages);
 INSERT INTO sf.usage_events(household_id,job_id,event_key,event_type,document_delta,page_delta) VALUES(d.household_id,j.id,j.id||':reserve','reserve',units,pages);
 INSERT INTO sf.outbox_events(household_id,topic,aggregate_id,event_key,payload) VALUES(d.household_id,'extraction',j.id,j.id||':initial',jsonb_build_object('job_id',j.id));
 PERFORM sf_private.idem_put('request_extraction',p,d.household_id,jsonb_build_object('id',j.id)); PERFORM sf_private.audit('request_extraction',d.household_id,j.id);
 RETURN to_jsonb(j);
END $$;
CREATE FUNCTION sf_private.cancel_extraction(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE d sf.documents; r jsonb;
BEGIN
 d:=sf_private.require_document((p->>'document_id')::uuid); r:=sf_private.idem_get('cancel_extraction',p);
 IF r IS NOT NULL THEN RETURN to_jsonb(d); END IF;
 PERFORM sf_private.expect_version(d.version,p->'expected_version');
 IF d.state NOT IN ('queued','processing') THEN RAISE EXCEPTION 'SF_INVALID_STATE'; END IF;
 PERFORM sf_private.stop_jobs(d.id,'USER_CANCELLED');
 UPDATE sf.documents SET state='cancelled' WHERE id=d.id RETURNING * INTO d;
 PERFORM sf_private.idem_put('cancel_extraction',p,d.household_id,jsonb_build_object('id',d.id));
 RETURN to_jsonb(d);
END $$;

CREATE FUNCTION sf_private.job_live(j sf.extraction_jobs) RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM sf.documents d JOIN sf.households h ON h.id=d.household_id
 JOIN sf.household_memberships m ON m.household_id=h.id AND m.user_id=j.requested_by
 JOIN sf.profiles p ON p.id=j.requested_by JOIN auth.users u ON u.id=p.id AND u.email_confirmed_at IS NOT NULL JOIN auth.sessions s ON s.user_id=p.id AND s.id=j.requested_session_id
 JOIN sf.consents c ON c.user_id=p.id AND c.purpose='ai_processing'
 JOIN sf_private.runtime_settings config ON config.singleton
 WHERE d.id=j.document_id AND d.deleted_at IS NULL AND d.state NOT IN ('deleting','deleted','cancelled')
 AND d.original_state='available' AND (d.original_expires_at IS NULL OR d.original_expires_at>now())
 AND (d.visibility='household' OR d.draft_expires_at>now())
 AND d.deletion_epoch=j.captured_document_epoch AND d.current_generation=j.generation
 AND h.state='active' AND h.deletion_epoch=j.captured_household_epoch AND m.state='active'
 AND m.membership_epoch=j.captured_membership_epoch AND p.state='active'
 AND s.created_at>now()-interval '30 days' AND (s.not_after IS NULL OR s.not_after>now())
 AND (p.session_invalid_before IS NULL OR s.created_at>=p.session_invalid_before)
 AND NOT EXISTS(SELECT 1 FROM sf.revoked_sessions r WHERE r.session_id=s.id)
 AND c.accepted AND c.version=j.captured_consent_version AND c.notice_version=j.consent_version
 AND c.provider_config_version=j.provider_configuration_version AND config.provider_config_version=j.provider_configuration_version);
$$;
CREATE FUNCTION sf_private.job_snapshot(j sf.extraction_jobs) RETURNS jsonb LANGUAGE sql SET search_path='' AS $$
 SELECT to_jsonb(j)||jsonb_build_object('document',(SELECT to_jsonb(d) FROM sf.documents d WHERE id=j.document_id),'pages',coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY page_number) FROM sf.document_pages p WHERE document_id=j.document_id AND original_deleted_at IS NULL),'[]'::jsonb));
$$;
CREATE FUNCTION sf_private.claim_attempt(job_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j sf.extraction_jobs;
BEGIN
 PERFORM sf_private.lock_domain(); SELECT * INTO j FROM sf.extraction_jobs WHERE id=job_id FOR UPDATE;
 IF NOT FOUND OR j.state NOT IN ('queued','retry_wait') OR j.next_attempt_at>now() THEN RETURN NULL; END IF;
 IF NOT sf_private.job_live(j) THEN
  UPDATE sf.extraction_jobs SET state='cancelled',error_code='STALE_AUTHORITY',finished_at=now() WHERE id=j.id;
  PERFORM sf_private.settle_usage(j.id,false); PERFORM sf_private.release_unstarted_cost(j.id); RETURN NULL;
 END IF;
 UPDATE sf.extraction_jobs SET state='running',lease_token=gen_random_uuid(),lease_until=now()+interval '150 seconds',attempt_deadline_at=now()+interval '120 seconds',external_started=false WHERE id=j.id RETURNING * INTO j;
 UPDATE sf.documents SET state='processing' WHERE id=j.document_id;
 RETURN sf_private.job_snapshot(j);
END $$;
CREATE FUNCTION sf_private.validate_attempt(job_id uuid,token uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j sf.extraction_jobs;
BEGIN
 PERFORM sf_private.lock_domain(); SELECT * INTO j FROM sf.extraction_jobs WHERE id=job_id FOR UPDATE;
 IF NOT FOUND OR j.state<>'running' OR j.lease_token IS DISTINCT FROM token OR j.lease_until<=now() OR j.attempt_deadline_at<=now() OR NOT sf_private.job_live(j) THEN RAISE EXCEPTION 'SF_STALE_LEASE'; END IF;
 RETURN sf_private.job_snapshot(j);
END $$;
CREATE FUNCTION sf_private.store_normalized_pages(job_id uuid,token uuid,pages jsonb,content_sha text,selection_sha text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j sf.extraction_jobs; p jsonb; d sf.documents;
BEGIN
 PERFORM sf_private.validate_attempt(job_id,token); SELECT * INTO j FROM sf.extraction_jobs WHERE id=job_id;
 SELECT * INTO d FROM sf.documents WHERE id=j.document_id;
 IF EXISTS(SELECT 1 FROM sf.document_pages WHERE document_id=d.id) THEN RETURN sf_private.job_snapshot(j); END IF;
 IF jsonb_typeof(pages)<>'array' OR jsonb_array_length(pages)<>d.selected_page_count OR content_sha !~ '^[0-9a-f]{64}$' OR selection_sha !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 FOR p IN SELECT value FROM jsonb_array_elements(pages) LOOP
  IF coalesce(p->>'object_key','') NOT LIKE 'pages/'||d.id||'/%' OR (p->>'page_number')::int NOT BETWEEN 1 AND d.selected_page_count OR p->>'sha256' !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
  INSERT INTO sf.document_pages(household_id,document_id,page_number,source_page_number,object_key,thumbnail_key,media_type,width_px,height_px,rotation,content_sha256)
  VALUES(d.household_id,d.id,(p->>'page_number')::int,(p->>'source_page_number')::int,p->>'object_key',p->>'thumbnail_key',p->>'media_type',(p->>'width_px')::int,(p->>'height_px')::int,coalesce((p->>'rotation')::int,0),decode(p->>'sha256','hex'));
 END LOOP;
 UPDATE sf.documents SET content_sha256=decode(content_sha,'hex'),selection_sha256=decode(selection_sha,'hex'),source_page_count=CASE WHEN d.upload_manifest->0->>'mime_type'='application/pdf' THEN coalesce((pages->0->>'source_page_count')::int,d.source_page_count) ELSE jsonb_array_length(d.upload_manifest) END WHERE id=d.id;
 RETURN sf_private.job_snapshot(j);
END $$;
CREATE FUNCTION sf_private.mark_raw_purged(job_id uuid,token uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j sf.extraction_jobs;
BEGIN
 PERFORM sf_private.validate_attempt(job_id,token); SELECT * INTO j FROM sf.extraction_jobs WHERE id=job_id;
 IF NOT EXISTS(SELECT 1 FROM sf.document_pages WHERE document_id=j.document_id) THEN RAISE EXCEPTION 'SF_INVALID_STATE'; END IF;
 UPDATE sf.documents SET upload_manifest=(SELECT jsonb_agg(value-'object_key') FROM jsonb_array_elements(upload_manifest)),raw_purged_at=now() WHERE id=j.document_id;
 RETURN true;
END $$;
CREATE FUNCTION sf_private.start_external_attempt(job_id uuid,token uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j sf.extraction_jobs; d sf.daily_attempt_counters; config sf_private.runtime_settings;
BEGIN
 PERFORM sf_private.validate_attempt(job_id,token); SELECT * INTO j FROM sf.extraction_jobs WHERE id=job_id;
 IF j.external_started THEN RETURN to_jsonb(j); END IF;
 IF j.attempt_count>=3 THEN RAISE EXCEPTION 'SF_LIMIT_ATTEMPTS'; END IF;
 IF NOT EXISTS(SELECT 1 FROM sf.document_pages WHERE document_id=j.document_id) THEN RAISE EXCEPTION 'SF_PAGES_NOT_VALIDATED'; END IF;
 SELECT * INTO config FROM sf_private.runtime_settings WHERE singleton;
 IF NOT EXISTS(SELECT 1 FROM sf.cost_reservations c JOIN sf.service_budgets b ON b.id=c.budget_id WHERE c.job_id=j.id AND c.attempt_no=j.attempt_count+1 AND c.state='reserved' AND b.ai_enabled AND b.spent_micros+b.reserved_micros<=b.budget_micros) THEN RAISE EXCEPTION 'SF_BUDGET_STOP'; END IF;
 INSERT INTO sf.daily_attempt_counters(household_id,local_date,attempt_limit) VALUES(j.household_id,(now() AT TIME ZONE 'Asia/Tokyo')::date,config.daily_attempt_limit) ON CONFLICT DO NOTHING;
 SELECT * INTO d FROM sf.daily_attempt_counters WHERE household_id=j.household_id AND local_date=(now() AT TIME ZONE 'Asia/Tokyo')::date FOR UPDATE;
 IF d.started_attempts>=d.attempt_limit THEN RAISE EXCEPTION 'SF_LIMIT_DAILY'; END IF;
 UPDATE sf.daily_attempt_counters SET started_attempts=started_attempts+1 WHERE household_id=d.household_id AND local_date=d.local_date;
 UPDATE sf.extraction_jobs SET attempt_count=attempt_count+1,external_started=true,stage='ocr' WHERE id=j.id RETURNING * INTO j;
 IF j.request_kind='user_reanalysis' AND j.attempt_count=1 THEN UPDATE sf.documents SET manual_reanalysis_count=manual_reanalysis_count+1 WHERE id=j.document_id; END IF;
 INSERT INTO sf.usage_events(household_id,job_id,event_key,event_type,attempt_no) VALUES(j.household_id,j.id,j.id||':attempt:'||j.attempt_count,'external_attempt',j.attempt_count);
 RETURN to_jsonb(j);
END $$;
CREATE FUNCTION sf_private.settle_cost(job_id uuid,attempt int,actual_micros bigint,metadata jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c sf.cost_reservations; j sf.extraction_jobs;
BEGIN
 PERFORM sf_private.lock_domain(); SELECT * INTO j FROM sf.extraction_jobs WHERE id=job_id;
 SELECT * INTO c FROM sf.cost_reservations cr WHERE cr.job_id=settle_cost.job_id AND attempt_no=attempt FOR UPDATE;
 IF NOT FOUND OR attempt>j.attempt_count OR actual_micros<0 THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 IF c.state='settled' THEN IF c.actual_micros IS DISTINCT FROM settle_cost.actual_micros THEN RAISE EXCEPTION 'SF_COST_CONFLICT'; END IF; RETURN to_jsonb(c); END IF;
 IF actual_micros IS NULL THEN UPDATE sf.cost_reservations SET state='unknown' WHERE id=c.id RETURNING * INTO c; RETURN to_jsonb(c); END IF;
 UPDATE sf.service_budgets SET reserved_micros=reserved_micros-c.estimated_micros,spent_micros=spent_micros+actual_micros,
 ai_enabled=ai_enabled AND (spent_micros+actual_micros+reserved_micros-c.estimated_micros<budget_micros),updated_at=now() WHERE id=c.budget_id;
 UPDATE sf.cost_reservations SET actual_micros=settle_cost.actual_micros,state='settled',settled_at=now(),metadata=c.metadata||jsonb_strip_nulls(jsonb_build_object('input_tokens',settle_cost.metadata->'input_tokens','output_tokens',settle_cost.metadata->'output_tokens','ocr_pages',settle_cost.metadata->'ocr_pages','native_currency',settle_cost.metadata->'native_currency','native_amount',settle_cost.metadata->'native_amount')) WHERE id=c.id RETURNING * INTO c;
 INSERT INTO sf.usage_events(household_id,job_id,event_key,event_type,attempt_no) VALUES(j.household_id,j.id,j.id||':cost:'||attempt,'cost_settle',attempt) ON CONFLICT DO NOTHING;
 PERFORM sf_private.budget_signal(c.budget_id);
 RETURN to_jsonb(c);
END $$;
CREATE FUNCTION sf_private.finish_attempt(job_id uuid,token uuid,result jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j sf.extraction_jobs; c jsonb; p jsonb; n int:=0; kind text;
BEGIN
 PERFORM sf_private.validate_attempt(job_id,token); SELECT * INTO j FROM sf.extraction_jobs WHERE id=job_id;
 kind:=result->>'result_kind';
 IF NOT j.external_started OR kind NOT IN ('candidates','no_candidates','unreadable') OR jsonb_typeof(result->'candidates')<>'array' OR jsonb_array_length(result->'candidates')>50 THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 IF (kind='candidates' AND jsonb_array_length(result->'candidates')=0) OR (kind<>'candidates' AND jsonb_array_length(result->'candidates')<>0) THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 FOR c IN SELECT value FROM jsonb_array_elements(result->'candidates') LOOP
  n:=n+1;
  IF coalesce(length(c->>'title'),0) NOT BETWEEN 1 AND 120 OR c->>'type' NOT IN ('event','task','material','payment') OR jsonb_typeof(c->'evidence')<>'array' OR (SELECT coalesce(sum(length(value->>'excerpt')),0) FROM jsonb_array_elements(c->'evidence'))>500 THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
  INSERT INTO sf.extraction_candidates(household_id,job_id,document_id,candidate_index,payload) VALUES(j.household_id,j.id,j.document_id,n,c);
 END LOOP;
 FOR p IN SELECT value FROM jsonb_array_elements(coalesce(result->'pages','[]'::jsonb)) LOOP
  UPDATE sf.document_pages SET ocr_text=p->>'ocr_text',ocr_blocks=p->'ocr_blocks' WHERE document_id=j.document_id AND page_number=(p->>'page_number')::int;
 END LOOP;
 UPDATE sf.extraction_jobs SET state=CASE WHEN kind='unreadable' THEN 'failed'::sf.job_state ELSE 'succeeded'::sf.job_state END,stage='complete',result_kind=kind,error_code=CASE WHEN kind='unreadable' THEN 'UNREADABLE' ELSE NULL END,finished_at=now(),lease_token=NULL WHERE id=j.id RETURNING * INTO j;
 UPDATE sf.documents SET state=CASE WHEN kind='unreadable' THEN 'failed'::sf.document_state ELSE 'review_required'::sf.document_state END WHERE id=j.document_id;
 PERFORM sf_private.settle_usage(j.id,kind<>'unreadable');
 PERFORM sf_private.analytics_server(CASE WHEN kind='unreadable' THEN 'extraction_failed' ELSE 'extraction_completed' END,j.requested_by,jsonb_build_object('candidate_count',n));
 RETURN to_jsonb(j);
END $$;
CREATE FUNCTION sf_private.fail_attempt(job_id uuid,token uuid,error text,retryable boolean) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j sf.extraction_jobs; retry boolean:=false;
BEGIN
 PERFORM sf_private.lock_domain(); SELECT * INTO j FROM sf.extraction_jobs WHERE id=job_id FOR UPDATE;
 IF NOT FOUND OR j.state<>'running' OR j.lease_token IS DISTINCT FROM token THEN RETURN NULL; END IF;
 IF error !~ '^[A-Z0-9_]{1,60}$' THEN error:='PROVIDER_FAILURE'; END IF;
 IF j.external_started THEN UPDATE sf.cost_reservations cr SET state='unknown' WHERE cr.job_id=j.id AND cr.attempt_no=j.attempt_count AND state='reserved'; END IF;
 IF retryable AND j.attempt_count BETWEEN 1 AND 2 AND sf_private.job_live(j) AND error NOT IN ('MODEL_REFUSAL','INVALID_MEDIA','UNREADABLE','CONSENT_REVOKED','BUDGET_STOP','LIMIT_DAILY') THEN retry:=sf_private.reserve_cost(j.id,j.attempt_count+1); END IF;
 UPDATE sf.extraction_jobs SET state=CASE WHEN retry THEN 'retry_wait'::sf.job_state ELSE 'failed'::sf.job_state END,error_code=error,lease_token=NULL,
 next_attempt_at=now()+CASE WHEN j.attempt_count<=1 THEN interval '5 seconds' ELSE interval '20 seconds' END,
 finished_at=CASE WHEN NOT retry THEN now() END WHERE id=j.id RETURNING * INTO j;
 UPDATE sf.documents SET state=CASE WHEN retry THEN 'queued'::sf.document_state ELSE 'failed'::sf.document_state END WHERE id=j.document_id AND state NOT IN ('deleted','deleting','cancelled');
 IF retry THEN
  INSERT INTO sf.outbox_events(household_id,topic,aggregate_id,event_key,payload,next_attempt_at) VALUES(j.household_id,'extraction',j.id,j.id||':retry:'||j.attempt_count,jsonb_build_object('job_id',j.id),j.next_attempt_at) ON CONFLICT DO NOTHING;
 ELSE PERFORM sf_private.settle_usage(j.id,false); PERFORM sf_private.release_unstarted_cost(j.id); END IF;
 RETURN to_jsonb(j);
END $$;
GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA sf_private TO sf_ops;

CREATE OR REPLACE FUNCTION sf_private.actor_is_active() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT sf_private.actor_id() IS NOT NULL AND sf_private.session_id() IS NOT NULL
 AND EXISTS(SELECT 1 FROM sf.profiles p JOIN auth.sessions s ON s.user_id=p.auth_user_id
   JOIN auth.users u ON u.id=p.id WHERE p.id=sf_private.actor_id() AND p.state='active'
   AND u.email_confirmed_at IS NOT NULL AND s.id=sf_private.session_id()
   AND s.created_at>now()-interval '30 days' AND (s.not_after IS NULL OR s.not_after>now())
   AND (p.session_invalid_before IS NULL OR s.created_at>=p.session_invalid_before))
 AND NOT EXISTS(SELECT 1 FROM sf.revoked_sessions WHERE session_id=sf_private.session_id());
$$;

-- P0 serializes short business mutations with one transaction advisory lock.
-- It is never held across storage/provider calls; this bounds lock-order risks at pilot scale.
CREATE FUNCTION sf_private.lock_domain() RETURNS void LANGUAGE sql SET search_path='' AS $$ SELECT pg_catalog.pg_advisory_xact_lock(19451001) $$;
CREATE FUNCTION sf_private.require_actor() RETURNS uuid LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 PERFORM sf_private.lock_domain();
 IF NOT sf_private.actor_is_active() THEN RAISE EXCEPTION 'SF_AUTH_REQUIRED'; END IF;
 PERFORM 1 FROM sf.profiles WHERE id=sf_private.actor_id() FOR UPDATE;
 RETURN sf_private.actor_id();
END $$;
CREATE FUNCTION sf_private.require_household(h uuid) RETURNS uuid LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 PERFORM sf_private.require_actor();
 IF NOT sf_private.is_member(h) THEN RAISE EXCEPTION 'SF_NOT_FOUND'; END IF;
 PERFORM 1 FROM sf.households WHERE id=h FOR UPDATE;
 RETURN h;
END $$;
CREATE FUNCTION sf_private.require_document(d uuid) RETURNS sf.documents LANGUAGE plpgsql SET search_path='' AS $$
DECLARE x sf.documents;
BEGIN
 PERFORM sf_private.require_actor();
 SELECT * INTO x FROM sf.documents WHERE id=d;
 IF NOT FOUND OR NOT sf_private.is_document_importer(x.household_id,d) THEN RAISE EXCEPTION 'SF_NOT_FOUND'; END IF;
 PERFORM sf_private.require_household(x.household_id);
 SELECT * INTO x FROM sf.documents WHERE id=d FOR UPDATE;
 RETURN x;
END $$;
CREATE FUNCTION sf_private.expect_version(actual bigint, expected jsonb) RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF expected IS NULL OR expected='null'::jsonb THEN RAISE EXCEPTION 'SF_VERSION_REQUIRED'; END IF;
 IF actual<>(expected#>>'{}')::bigint THEN RAISE EXCEPTION 'SF_VERSION_CONFLICT'; END IF;
END $$;
CREATE FUNCTION sf_private.idem_get(op text,p jsonb) RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE r sf.api_idempotency; k uuid; h bytea;
BEGIN
 k:=(p->>'idempotency_key')::uuid;
 IF k IS NULL THEN RAISE EXCEPTION 'SF_IDEMPOTENCY_REQUIRED'; END IF;
 h:=pg_catalog.sha256(pg_catalog.convert_to(p::text,'UTF8'));
 SELECT * INTO r FROM sf.api_idempotency WHERE actor_id=sf_private.actor_id() AND route_key=op
 AND key_hash=pg_catalog.sha256(pg_catalog.convert_to(k::text,'UTF8'));
 IF FOUND THEN
  IF r.request_hash<>h THEN RAISE EXCEPTION 'SF_IDEMPOTENCY_CONFLICT'; END IF;
  RETURN r.response_ref;
 END IF;
 RETURN NULL;
END $$;
CREATE FUNCTION sf_private.idem_put(op text,p jsonb,h uuid,r jsonb) RETURNS void LANGUAGE sql SET search_path='' AS $$
 INSERT INTO sf.api_idempotency(actor_id,household_id,route_key,key_hash,request_hash,state,response_status,response_ref)
 VALUES(sf_private.actor_id(),h,op,pg_catalog.sha256(pg_catalog.convert_to(p->>'idempotency_key','UTF8')),
 pg_catalog.sha256(pg_catalog.convert_to(p::text,'UTF8')),'succeeded',200,r);
$$;
CREATE FUNCTION sf_private.audit(op text,h uuid,r uuid) RETURNS void LANGUAGE sql SET search_path='' AS $$
 INSERT INTO sf.audit_events(household_id,actor_id,operation,resource_type,resource_id,request_id,outcome)
 VALUES(h,sf_private.actor_id(),op,'p0',r,gen_random_uuid(),'allowed');
$$;
CREATE FUNCTION sf_private.bootstrap_profile(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a sf_private.pilot_admissions; result sf.profiles;
BEGIN
 PERFORM sf_private.lock_domain();
 IF NOT EXISTS(SELECT 1 FROM auth.users u JOIN auth.sessions s ON s.user_id=u.id
  WHERE u.id=sf_private.actor_id() AND u.email_confirmed_at IS NOT NULL AND s.id=sf_private.session_id()
  AND s.created_at>now()-interval '30 days' AND (s.not_after IS NULL OR s.not_after>now()))
  OR EXISTS(SELECT 1 FROM sf.revoked_sessions WHERE session_id=sf_private.session_id()) THEN RAISE EXCEPTION 'SF_AUTH_REQUIRED'; END IF;
 SELECT * INTO a FROM sf_private.pilot_admissions WHERE auth_user_id=sf_private.actor_id() AND expires_at>now();
 IF NOT FOUND THEN RAISE EXCEPTION 'SF_PILOT_NOT_ADMITTED'; END IF;
 IF coalesce(length(trim(p->>'display_name')),0) NOT BETWEEN 1 AND 50 OR coalesce(length(p->>'terms_version'),0)=0 OR coalesce(length(p->>'privacy_version'),0)=0 THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 INSERT INTO sf.profiles(id,auth_user_id,display_name,pilot_admission_id,pilot_admission_config_version)
 VALUES(sf_private.actor_id(),sf_private.actor_id(),trim(p->>'display_name'),a.id,a.config_version) ON CONFLICT(id) DO NOTHING;
 SELECT * INTO result FROM sf.profiles WHERE id=sf_private.actor_id();
 IF result.state<>'active' THEN RAISE EXCEPTION 'SF_AUTH_REQUIRED'; END IF;
 INSERT INTO sf.consents(user_id,purpose,accepted,notice_version,granted_at)
 VALUES(result.id,'terms',true,p->>'terms_version',now()),(result.id,'privacy',true,p->>'privacy_version',now()) ON CONFLICT(user_id,purpose) DO NOTHING;
 INSERT INTO sf.consents(user_id,purpose,accepted,notice_version)
 VALUES(result.id,'ai_processing',false,'p0-v1'),(result.id,'optional_analytics',false,'p0-v1') ON CONFLICT(user_id,purpose) DO NOTHING;
 RETURN to_jsonb(result);
END $$;
CREATE FUNCTION sf_private.create_household(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u uuid; h uuid; r jsonb; a sf_private.pilot_admissions; profile sf.profiles; result sf.households;
BEGIN
 u:=sf_private.require_actor(); r:=sf_private.idem_get('create_household',p);
 IF r IS NOT NULL THEN SELECT * INTO result FROM sf.households WHERE id=(r->>'id')::uuid AND sf_private.is_member(id); RETURN to_jsonb(result); END IF;
 SELECT * INTO profile FROM sf.profiles WHERE id=u;
 SELECT * INTO a FROM sf_private.pilot_admissions WHERE auth_user_id=u AND expires_at>now() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SF_PILOT_NOT_ADMITTED'; END IF;
 IF EXISTS(SELECT 1 FROM sf.household_memberships WHERE user_id=u AND state='active') THEN RAISE EXCEPTION 'SF_HOUSEHOLD_EXISTS'; END IF;
 IF a.claimed_at IS NOT NULL OR profile.pilot_claimed_at IS NOT NULL THEN RAISE EXCEPTION 'SF_PILOT_ALREADY_CLAIMED'; END IF;
 IF coalesce(length(trim(p->>'name')),0) NOT BETWEEN 1 AND 50 OR coalesce(p->>'timezone','Asia/Tokyo')<>'Asia/Tokyo' THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 h:=gen_random_uuid();
 INSERT INTO sf.households(id,name,owner_user_id) VALUES(h,trim(p->>'name'),u) RETURNING * INTO result;
 INSERT INTO sf.household_memberships(household_id,user_id,role) VALUES(h,u,'owner');
 UPDATE sf.profiles SET pilot_claimed_at=now(),pilot_household_id=h WHERE id=u;
 UPDATE sf_private.pilot_admissions SET claimed_at=now() WHERE id=a.id;
 INSERT INTO sf.usage_periods(household_id,period_kind,starts_at,ends_at,allowance_documents,allowance_pages)
 VALUES(h,'pilot',now(),now()+interval '14 days',50,150);
 PERFORM sf_private.idem_put('create_household',p,h,jsonb_build_object('id',h)); PERFORM sf_private.audit('create_household',h,h);
 RETURN to_jsonb(result);
END $$;

CREATE FUNCTION sf_private.settle_usage(j uuid,consume boolean) RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE r sf.usage_reservations;
BEGIN
 SELECT * INTO r FROM sf.usage_reservations WHERE job_id=j AND state='reserved' FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;
 UPDATE sf.usage_periods SET reserved_documents=reserved_documents-r.document_units,reserved_pages=reserved_pages-r.page_units,
 consumed_documents=consumed_documents+CASE WHEN consume THEN r.document_units ELSE 0 END,
 consumed_pages=consumed_pages+CASE WHEN consume THEN r.page_units ELSE 0 END WHERE id=r.period_id;
 UPDATE sf.usage_reservations SET state=CASE WHEN consume THEN 'consumed' ELSE 'released' END,settled_at=now() WHERE id=r.id;
 INSERT INTO sf.usage_events(household_id,job_id,event_key,event_type,document_delta,page_delta)
 VALUES(r.household_id,j,j::text||CASE WHEN consume THEN ':consume' ELSE ':release' END,CASE WHEN consume THEN 'consume' ELSE 'release' END,r.document_units,r.page_units) ON CONFLICT DO NOTHING;
END $$;
CREATE FUNCTION sf_private.release_unstarted_cost(j uuid) RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE c sf.cost_reservations; n int;
BEGIN
 SELECT attempt_count INTO n FROM sf.extraction_jobs WHERE id=j;
 FOR c IN SELECT * FROM sf.cost_reservations WHERE job_id=j AND state='reserved' AND attempt_no>n FOR UPDATE LOOP
  UPDATE sf.service_budgets SET reserved_micros=reserved_micros-c.estimated_micros WHERE id=c.budget_id;
  UPDATE sf.cost_reservations SET state='released',settled_at=now() WHERE id=c.id;
 END LOOP;
 UPDATE sf.cost_reservations SET state='unknown' WHERE job_id=j AND state='reserved' AND attempt_no<=n;
END $$;
CREATE FUNCTION sf_private.stop_jobs(d uuid,code text) RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE j sf.extraction_jobs;
BEGIN
 FOR j IN SELECT * FROM sf.extraction_jobs WHERE document_id=d AND state IN ('queued','running','retry_wait') FOR UPDATE LOOP
  UPDATE sf.extraction_jobs SET state='cancelled',error_code=code,finished_at=now(),lease_token=NULL WHERE id=j.id;
  PERFORM sf_private.settle_usage(j.id,false); PERFORM sf_private.release_unstarted_cost(j.id);
 END LOOP;
END $$;
CREATE FUNCTION sf_private.update_consent(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u uuid; c sf.consents; r jsonb; d record;
BEGIN
 u:=sf_private.require_actor();
 IF p->>'purpose' NOT IN ('ai_processing','optional_analytics') OR jsonb_typeof(p->'accepted')<>'boolean' OR coalesce(length(p->>'notice_version'),0)=0 THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 r:=sf_private.idem_get('update_consent',p);
 IF r IS NOT NULL THEN SELECT * INTO c FROM sf.consents WHERE user_id=u AND purpose=p->>'purpose'; RETURN to_jsonb(c); END IF;
 SELECT * INTO c FROM sf.consents WHERE user_id=u AND purpose=p->>'purpose' FOR UPDATE;
 PERFORM sf_private.expect_version(coalesce(c.version,0),p->'expected_version');
 IF p->>'purpose'='ai_processing' AND (p->>'accepted')::boolean AND NOT EXISTS(SELECT 1 FROM sf_private.runtime_settings WHERE provider_config_version=p->>'provider_config_version') THEN RAISE EXCEPTION 'SF_CONFIG_VERSION'; END IF;
 INSERT INTO sf.consents(user_id,purpose,accepted,notice_version,provider_config_version,granted_at,revoked_at)
 VALUES(u,p->>'purpose',(p->>'accepted')::boolean,p->>'notice_version',p->>'provider_config_version',CASE WHEN (p->>'accepted')::boolean THEN now() END,CASE WHEN NOT (p->>'accepted')::boolean THEN now() END)
 ON CONFLICT(user_id,purpose) DO UPDATE SET accepted=excluded.accepted,notice_version=excluded.notice_version,provider_config_version=excluded.provider_config_version,
 granted_at=CASE WHEN excluded.accepted THEN now() ELSE sf.consents.granted_at END,revoked_at=CASE WHEN NOT excluded.accepted THEN now() ELSE NULL END RETURNING * INTO c;
 IF NOT c.accepted AND c.purpose='ai_processing' THEN
  FOR d IN SELECT id FROM sf.documents WHERE created_by=u AND state IN ('queued','processing') LOOP
   PERFORM sf_private.stop_jobs(d.id,'CONSENT_REVOKED'); UPDATE sf.documents SET state='cancelled' WHERE id=d.id;
  END LOOP;
 END IF;
 IF NOT c.accepted AND c.purpose='optional_analytics' THEN DELETE FROM sf_private.analytics_events WHERE user_id=u; END IF;
 PERFORM sf_private.idem_put('update_consent',p,NULL,jsonb_build_object('id',c.id)); PERFORM sf_private.audit('update_consent',NULL,c.id);
 RETURN to_jsonb(c);
END $$;
CREATE FUNCTION sf_private.register_document(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE h uuid; d sf.documents; r jsonb; f jsonb; sel jsonb; manifest jsonb:='[]'; bytes bigint:=0; pdf_count int:=0; n int; fid uuid; did uuid:=gen_random_uuid();
BEGIN
 h:=sf_private.require_household((p->>'household_id')::uuid); r:=sf_private.idem_get('register_document',p);
 IF r IS NOT NULL THEN SELECT * INTO d FROM sf.documents WHERE id=(r->>'id')::uuid AND sf_private.is_document_importer(h,id); IF NOT FOUND THEN RAISE EXCEPTION 'SF_NOT_FOUND'; END IF; RETURN to_jsonb(d); END IF;
 IF NOT EXISTS(SELECT 1 FROM sf.consents c JOIN sf_private.runtime_settings s ON s.provider_config_version=c.provider_config_version WHERE c.user_id=sf_private.actor_id() AND c.purpose='ai_processing' AND c.accepted) THEN RAISE EXCEPTION 'SF_CONSENT_REQUIRED'; END IF;
 SELECT * INTO d FROM sf.documents WHERE household_id=h AND created_by=sf_private.actor_id() AND client_document_key=(p->>'client_document_key')::uuid;
 IF FOUND THEN RAISE EXCEPTION 'SF_DOCUMENT_KEY_EXISTS'; END IF;
 IF (SELECT count(*) FROM sf.documents WHERE household_id=h AND state IN ('uploading','ready') AND deleted_at IS NULL)>=2 THEN RAISE EXCEPTION 'SF_LIMIT_UPLOADS'; END IF;
 IF jsonb_typeof(p->'files')<>'array' OR jsonb_array_length(p->'files') NOT BETWEEN 1 AND 5 OR jsonb_typeof(p->'selected_pages')<>'array' OR jsonb_array_length(p->'selected_pages') NOT BETWEEN 0 AND 5 THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 FOR f IN SELECT value FROM jsonb_array_elements(p->'files') LOOP
  fid:=(f->>'file_key')::uuid;
  IF fid IS NULL OR (f->>'expected_bytes')::bigint<=0 OR f->>'mime_type' NOT IN ('image/jpeg','image/png','application/pdf') THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
  bytes:=bytes+(f->>'expected_bytes')::bigint; IF f->>'mime_type'='application/pdf' THEN pdf_count:=pdf_count+1; END IF;
  manifest:=manifest||jsonb_build_array(jsonb_build_object('file_key',fid,'expected_bytes',(f->>'expected_bytes')::bigint,'mime_type',f->>'mime_type','object_key','raw/'||did||'/'||fid,'upload_state','pending','received_bytes',0));
 END LOOP;
 IF bytes>20000000 OR (pdf_count>0 AND jsonb_array_length(manifest)<>1) OR (SELECT count(DISTINCT value->>'file_key') FROM jsonb_array_elements(manifest))<>jsonb_array_length(manifest) THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 FOR sel IN SELECT value FROM jsonb_array_elements(p->'selected_pages') LOOP
  IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(manifest) mf WHERE mf->>'file_key'=sel->>'file_key') OR (sel->>'source_page_number')::int NOT BETWEEN 1 AND 50 OR coalesce((sel->>'rotation')::int,0) NOT IN (0,90,180,270) THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
  IF pdf_count=0 AND (sel->>'source_page_number')::int<>1 THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 END LOOP;
 IF (SELECT count(DISTINCT (value->>'file_key',value->>'source_page_number')) FROM jsonb_array_elements(p->'selected_pages'))<>jsonb_array_length(p->'selected_pages') THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 INSERT INTO sf.documents(id,household_id,created_by,client_document_key,title,upload_manifest,total_bytes,selected_pages,selected_page_count)
 VALUES(did,h,sf_private.actor_id(),(p->>'client_document_key')::uuid,coalesce(nullif(p->>'title',''),'読み取り資料'),manifest,bytes,p->'selected_pages',nullif(jsonb_array_length(p->'selected_pages'),0)) RETURNING * INTO d;
 PERFORM sf_private.idem_put('register_document',p,h,jsonb_build_object('id',d.id)); PERFORM sf_private.audit('register_document',h,d.id);
 RETURN to_jsonb(d);
END $$;
CREATE FUNCTION sf_private.claim_upload(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE d sf.documents; f jsonb; manifest jsonb:='[]'; token uuid:=gen_random_uuid(); found_file boolean:=false;
BEGIN
 d:=sf_private.require_document((p->>'document_id')::uuid);
 IF d.upload_expires_at<=now() OR d.state NOT IN ('uploading','ready') THEN RAISE EXCEPTION 'SF_UPLOAD_EXPIRED'; END IF;
 FOR f IN SELECT value FROM jsonb_array_elements(d.upload_manifest) LOOP
  IF f->>'file_key'=p->>'file_key' THEN
   found_file:=true;
   IF f->>'upload_state'='complete' THEN RETURN jsonb_build_object('completed',true,'file',f,'document_epoch',d.deletion_epoch); END IF;
   IF f->>'upload_state'='receiving' AND (f->>'lease_until')::timestamptz>now() THEN RAISE EXCEPTION 'SF_UPLOAD_BUSY'; END IF;
   f:=f||jsonb_build_object('upload_state','receiving','object_key','raw/'||d.id||'/'||token,'lease_token',token,'lease_until',now()+interval '150 seconds','deadline',now()+interval '120 seconds');
  END IF;
  manifest:=manifest||jsonb_build_array(f);
 END LOOP;
 IF NOT found_file THEN RAISE EXCEPTION 'SF_NOT_FOUND'; END IF;
 UPDATE sf.documents SET upload_manifest=manifest WHERE id=d.id;
 SELECT value INTO f FROM jsonb_array_elements(manifest) WHERE value->>'file_key'=p->>'file_key';
 RETURN jsonb_build_object('completed',false,'lease_token',token,'file',f,'document_epoch',d.deletion_epoch);
END $$;
CREATE FUNCTION sf_private.finalize_upload(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE d sf.documents; f jsonb; manifest jsonb:='[]'; found_file boolean:=false;
BEGIN
 d:=sf_private.require_document((p->>'document_id')::uuid);
 IF d.state NOT IN ('uploading','ready') OR d.upload_expires_at<=now() OR p->>'sha256' !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 FOR f IN SELECT value FROM jsonb_array_elements(d.upload_manifest) LOOP
  IF f->>'file_key'=p->>'file_key' THEN
   found_file:=true;
   IF f->>'upload_state'='complete' THEN
    IF f->>'actual_sha256'<>p->>'sha256' OR (f->>'received_bytes')::bigint<>(p->>'received_bytes')::bigint THEN RAISE EXCEPTION 'SF_UPLOAD_CONTENT_CONFLICT'; END IF;
    RETURN to_jsonb(d);
   END IF;
   IF f->>'lease_token' IS DISTINCT FROM p->>'lease_token' OR (f->>'lease_until')::timestamptz<=now() OR (f->>'deadline')::timestamptz<=now() THEN RAISE EXCEPTION 'SF_STALE_LEASE'; END IF;
   IF (f->>'expected_bytes')::bigint<>(p->>'received_bytes')::bigint THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
   f:=(f-'lease_token'-'lease_until'-'deadline')||jsonb_build_object('upload_state','complete','actual_sha256',p->>'sha256','received_bytes',(p->>'received_bytes')::bigint,'completed_at',now());
  END IF;
  manifest:=manifest||jsonb_build_array(f);
 END LOOP;
 IF NOT found_file THEN RAISE EXCEPTION 'SF_NOT_FOUND'; END IF;
 UPDATE sf.documents SET upload_manifest=manifest,state=CASE WHEN NOT EXISTS(SELECT 1 FROM jsonb_array_elements(manifest) WHERE value->>'upload_state'<>'complete') THEN 'ready'::sf.document_state ELSE 'uploading'::sf.document_state END WHERE id=d.id RETURNING * INTO d;
 RETURN to_jsonb(d);
END $$;
CREATE FUNCTION sf_private.validate_item(v jsonb) RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE a jsonb:=coalesce(v->'acknowledged_issues','[]'::jsonb);
BEGIN
 IF jsonb_typeof(v)<>'object' OR coalesce(length(trim(v->>'title')),0) NOT BETWEEN 1 AND 120
 OR v->>'type' NOT IN ('event','task','material','payment') OR v->>'scope' NOT IN ('household','unassigned')
 OR v->>'date_mode' NOT IN ('date','datetime','unknown') OR coalesce(v->>'timezone','Asia/Tokyo')<>'Asia/Tokyo'
 OR jsonb_typeof(a)<>'array' OR jsonb_array_length(a)>50 OR octet_length(a::text)>4000
 OR (v->>'assignee_id' IS NOT NULL AND (v->>'assignee_id')::uuid<>sf_private.actor_id()) THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 IF v->>'date_mode'='unknown' AND NOT a ? 'date_unknown' THEN RAISE EXCEPTION 'SF_REVIEW_REQUIRED'; END IF;
 IF v->>'scope'='unassigned' AND NOT a ? 'scope_unassigned' THEN RAISE EXCEPTION 'SF_REVIEW_REQUIRED'; END IF;
 IF v->>'type'='material' AND (v->>'prepare_on')::date>(v->>'required_on')::date AND NOT a ? 'prepare_after_required' THEN RAISE EXCEPTION 'SF_REVIEW_REQUIRED'; END IF;
 IF coalesce(v->>'condition_text','')<>'' AND NOT a ? 'conditional_item' THEN RAISE EXCEPTION 'SF_REVIEW_REQUIRED'; END IF;
 IF v->>'type'='payment' AND (v->>'amount_jpy' IS NULL OR coalesce(v->>'amount_basis','unknown')='unknown') AND NOT a ? 'amount_unknown' THEN RAISE EXCEPTION 'SF_REVIEW_REQUIRED'; END IF;
END $$;
CREATE FUNCTION sf_private.insert_item(h uuid,k uuid,v jsonb,d uuid,c uuid) RETURNS sf.action_items LANGUAGE plpgsql SET search_path='' AS $$
DECLARE i sf.action_items; hash bytea; retention timestamp;
BEGIN
 PERFORM sf_private.validate_item(v); hash:=pg_catalog.sha256(pg_catalog.convert_to(v::text,'UTF8'));
 SELECT * INTO i FROM sf.action_items WHERE household_id=h AND client_item_key=k;
 IF FOUND THEN
  IF i.initial_payload_hash IS DISTINCT FROM hash OR i.source_candidate_key IS DISTINCT FROM c OR i.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'SF_ITEM_KEY_EXISTS'; END IF;
  RETURN i;
 END IF;
 retention:=greatest(now() AT TIME ZONE 'Asia/Tokyo',coalesce((v->>'due_date')::timestamp,(v->>'end_date')::timestamp,((v->>'end_at')::timestamptz AT TIME ZONE 'Asia/Tokyo')))+interval '24 months';
 INSERT INTO sf.action_items(household_id,client_item_key,type,scope,status,title,description,condition_text,date_mode,due_date,due_time,start_date,end_date,start_at,end_at,timezone,required_on,prepare_on,date_expression,amount_jpy,amount_basis,payment_method_note,assignee_id,source_document_id,source_candidate_id,source_candidate_key,variant_key,source_state,acknowledged_issues,confirmed_by,updated_by,retention_until,initial_payload_hash)
 VALUES(h,k,(v->>'type')::sf.item_type,(v->>'scope')::sf.item_scope,coalesce(v->>'status','open')::sf.item_status,trim(v->>'title'),v->>'description',v->>'condition_text',(v->>'date_mode')::sf.date_mode,(v->>'due_date')::date,(v->>'due_time')::time,(v->>'start_date')::date,(v->>'end_date')::date,(v->>'start_at')::timestamptz,(v->>'end_at')::timestamptz,'Asia/Tokyo',(v->>'required_on')::date,(v->>'prepare_on')::date,v->>'date_expression',(v->>'amount_jpy')::bigint,coalesce(v->>'amount_basis',CASE WHEN v->>'type'='payment' THEN 'unknown' ELSE 'not_applicable' END),nullif(v->>'payment_method_note',''),(v->>'assignee_id')::uuid,d,c,c,CASE WHEN c IS NOT NULL THEN 'shared' END,CASE WHEN d IS NOT NULL THEN 'available' ELSE 'none' END,coalesce(v->'acknowledged_issues','[]'),sf_private.actor_id(),sf_private.actor_id(),retention AT TIME ZONE 'Asia/Tokyo',hash) RETURNING * INTO i;
 INSERT INTO sf.item_revisions(household_id,item_id,item_version,actor_id,changed_fields) VALUES(h,i.id,i.version,sf_private.actor_id(),jsonb_build_object('created',v));
 RETURN i;
END $$;
CREATE FUNCTION sf_private.create_manual_item(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE h uuid; r jsonb; i sf.action_items; existed boolean;
BEGIN
 h:=sf_private.require_household((p->>'household_id')::uuid); r:=sf_private.idem_get('create_manual_item',p);
 IF r IS NOT NULL THEN SELECT * INTO i FROM sf.action_items WHERE id=(r->>'id')::uuid AND deleted_at IS NULL; IF NOT FOUND THEN RAISE EXCEPTION 'SF_NOT_FOUND'; END IF; RETURN to_jsonb(i); END IF;
 existed:=EXISTS(SELECT 1 FROM sf.action_items WHERE household_id=h AND client_item_key=(p->>'client_item_key')::uuid);
 i:=sf_private.insert_item(h,(p->>'client_item_key')::uuid,coalesce(p->'payload',p->'value'),NULL,NULL);
 PERFORM sf_private.idem_put('create_manual_item',p,h,jsonb_build_object('id',i.id)); PERFORM sf_private.audit('create_manual_item',h,i.id);
 IF NOT existed THEN PERFORM sf_private.analytics_server('item_confirmed',sf_private.actor_id(),jsonb_build_object('candidate_count',1)); END IF;
 RETURN to_jsonb(i);
END $$;
CREATE FUNCTION sf_private.confirm_candidates(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE d sf.documents; r jsonb; s jsonb; c sf.extraction_candidates; j sf.extraction_jobs; i sf.action_items; v jsonb; e jsonb; flag jsonb; ack text; ids jsonb:='[]'; receipt jsonb;
BEGIN
 d:=sf_private.require_document((p->>'document_id')::uuid); r:=sf_private.idem_get('confirm_candidates',p);
 IF r IS NOT NULL THEN RETURN r; END IF;
 PERFORM sf_private.expect_version(d.version,p->'expected_version');
 IF d.state NOT IN ('review_required','confirmed') OR NOT coalesce((coalesce(p->>'share_original_accepted',p->>'acknowledge_document_shared'))::boolean,false) OR jsonb_typeof(p->'selections')<>'array' OR jsonb_array_length(p->'selections')>50 THEN RAISE EXCEPTION 'SF_REVIEW_REQUIRED'; END IF;
 IF (jsonb_array_length(p->'selections')=0) IS DISTINCT FROM coalesce((p->>'save_document_only')::boolean,false) THEN RAISE EXCEPTION 'SF_REVIEW_REQUIRED'; END IF;
 IF p ? 'generation' AND (p->>'generation')::int<>d.current_generation THEN RAISE EXCEPTION 'SF_VERSION_CONFLICT'; END IF;
 FOR s IN SELECT value FROM jsonb_array_elements(p->'selections') LOOP
  IF coalesce(s->>'operation','create')<>'create' OR coalesce(s->>'variant_key','shared')<>'shared' THEN RAISE EXCEPTION 'SF_P1_REQUIRED'; END IF;
  SELECT * INTO c FROM sf.extraction_candidates WHERE id=(s->>'candidate_id')::uuid AND document_id=d.id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SF_NOT_FOUND'; END IF;
  SELECT * INTO j FROM sf.extraction_jobs WHERE id=c.job_id;
  IF j.generation<>d.current_generation OR j.state<>'succeeded' OR c.review_state='discarded' THEN RAISE EXCEPTION 'SF_VERSION_CONFLICT'; END IF;
  PERFORM sf_private.expect_version(c.version,coalesce(s->'expected_version',s->'candidate_version'));
  IF jsonb_array_length(c.confirmed_variants)>0 THEN RAISE EXCEPTION 'SF_CANDIDATE_ALREADY_CONFIRMED'; END IF;
  v:=coalesce(s->'payload',s->'value');
  IF v->>'date_mode'<>'unknown' THEN
   IF EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(c.payload->'issues','[]')) issue WHERE issue->>'code' IN ('INVALID_DATE','DATE_ORDER_INVALID'))
    AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['due_date','due_time','start_date','end_date','start_at','end_at','required_on','prepare_on']) field WHERE v->field IS DISTINCT FROM c.payload->field) THEN RAISE EXCEPTION 'SF_DATE_CORRECTION_REQUIRED'; END IF;
   IF EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(c.payload->'issues','[]')) issue WHERE issue->>'code' IN ('WEEKDAY_MISMATCH','RELATIVE_BASE_MISSING'))
    AND (CASE WHEN v->>'type'='event' THEN coalesce(v->>'start_date',v->>'start_at') ELSE v->>'due_date' END) IS NOT DISTINCT FROM (CASE WHEN c.payload->>'type'='event' THEN coalesce(c.payload->>'start_date',c.payload->>'start_at') ELSE c.payload->>'due_date' END) THEN RAISE EXCEPTION 'SF_DATE_CORRECTION_REQUIRED'; END IF;
  END IF;
  FOR flag IN SELECT value FROM jsonb_array_elements(coalesce(c.payload->'inference_flags','[]')) UNION SELECT value->'code' FROM jsonb_array_elements(coalesce(c.payload->'issues','[]')) LOOP
   ack:=sf_private.required_ack(flag#>>'{}',v);
   IF ack IS NOT NULL AND NOT coalesce(v->'acknowledged_issues','[]') ? ack THEN RAISE EXCEPTION 'SF_REVIEW_REQUIRED'; END IF;
  END LOOP;
  i:=sf_private.insert_item(d.household_id,(s->>'client_item_key')::uuid,v,d.id,c.id);
  FOR e IN SELECT value FROM jsonb_array_elements(coalesce(c.payload->'evidence','[]')) LOOP
   INSERT INTO sf.item_evidence(household_id,item_id,field_name,source_document_id,page_number,source_page_number,excerpt,inferred)
   VALUES(d.household_id,i.id,e->>'field',d.id,(e->>'page_number')::int,(SELECT source_page_number FROM sf.document_pages WHERE document_id=d.id AND page_number=(e->>'page_number')::int),e->>'excerpt',jsonb_array_length(coalesce(c.payload->'inference_flags','[]'))>0);
  END LOOP;
  receipt:=jsonb_build_object('operation','create','variant_key','shared','client_item_key',i.client_item_key,'item_id',i.id,'request_hash',encode(pg_catalog.sha256(pg_catalog.convert_to(v::text,'UTF8')),'hex'));
  UPDATE sf.extraction_candidates SET edited_payload=v,review_state='reviewed',confirmed_variants=confirmed_variants||jsonb_build_array(receipt) WHERE id=c.id;
  ids:=ids||jsonb_build_array(i.id);
 END LOOP;
 UPDATE sf.documents SET visibility='household',state='confirmed',first_confirmed_at=coalesce(first_confirmed_at,now()),original_expires_at=coalesce(original_expires_at,now()+interval '30 days') WHERE id=d.id RETURNING * INTO d;
 r:=jsonb_build_object('document_id',d.id,'document_version',d.version,'item_ids',ids);
 PERFORM sf_private.idem_put('confirm_candidates',p,d.household_id,r); PERFORM sf_private.audit('confirm_candidates',d.household_id,d.id);
 PERFORM sf_private.analytics_server('item_confirmed',sf_private.actor_id(),jsonb_build_object('candidate_count',jsonb_array_length(ids)));
 RETURN r;
END $$;
CREATE FUNCTION sf_private.update_item(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE i sf.action_items; old sf.action_items; r jsonb; v jsonb;
BEGIN
 PERFORM sf_private.require_actor(); SELECT * INTO i FROM sf.action_items WHERE id=(p->>'item_id')::uuid;
 IF NOT FOUND OR NOT sf_private.can_read_item(i.household_id,i.id) THEN RAISE EXCEPTION 'SF_NOT_FOUND'; END IF;
 PERFORM sf_private.require_household(i.household_id); r:=sf_private.idem_get('update_item',p);
 IF r IS NOT NULL THEN RETURN to_jsonb(i); END IF;
 PERFORM sf_private.expect_version(i.version,p->'expected_version'); old:=i; v:=coalesce(p->'payload',p->'value');
 PERFORM sf_private.validate_item(v);
 UPDATE sf.action_items SET type=(v->>'type')::sf.item_type,scope=(v->>'scope')::sf.item_scope,status=coalesce(v->>'status','open')::sf.item_status,title=trim(v->>'title'),description=v->>'description',condition_text=v->>'condition_text',date_mode=(v->>'date_mode')::sf.date_mode,due_date=(v->>'due_date')::date,due_time=(v->>'due_time')::time,start_date=(v->>'start_date')::date,end_date=(v->>'end_date')::date,start_at=(v->>'start_at')::timestamptz,end_at=(v->>'end_at')::timestamptz,required_on=(v->>'required_on')::date,prepare_on=(v->>'prepare_on')::date,date_expression=v->>'date_expression',amount_jpy=(v->>'amount_jpy')::bigint,amount_basis=coalesce(v->>'amount_basis',CASE WHEN v->>'type'='payment' THEN 'unknown' ELSE 'not_applicable' END),payment_method_note=nullif(v->>'payment_method_note',''),acknowledged_issues=coalesce(v->'acknowledged_issues','[]'),updated_by=sf_private.actor_id(),user_updated_at=now(),retention_until=(greatest(now() AT TIME ZONE 'Asia/Tokyo',coalesce((v->>'due_date')::timestamp,(v->>'end_date')::timestamp,((v->>'end_at')::timestamptz AT TIME ZONE 'Asia/Tokyo')))+interval '24 months') AT TIME ZONE 'Asia/Tokyo' WHERE id=i.id RETURNING * INTO i;
 INSERT INTO sf.item_revisions(household_id,item_id,item_version,actor_id,changed_fields) VALUES(i.household_id,i.id,i.version,sf_private.actor_id(),jsonb_build_object('before',to_jsonb(old)-'initial_payload_hash','after',v));
 PERFORM sf_private.idem_put('update_item',p,i.household_id,jsonb_build_object('id',i.id)); PERFORM sf_private.audit('update_item',i.household_id,i.id);
 RETURN to_jsonb(i);
END $$;
CREATE FUNCTION sf_private.prepare_calendar_export(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE i sf.action_items; e sf.calendar_exports; r jsonb;
BEGIN
 PERFORM sf_private.require_actor(); SELECT * INTO i FROM sf.action_items WHERE id=(p->>'item_id')::uuid;
 IF NOT FOUND OR NOT sf_private.can_read_item(i.household_id,i.id) THEN RAISE EXCEPTION 'SF_NOT_FOUND'; END IF;
 PERFORM sf_private.require_household(i.household_id); r:=sf_private.idem_get('prepare_calendar_export',p);
 IF r IS NOT NULL THEN SELECT * INTO e FROM sf.calendar_exports WHERE id=(r->>'id')::uuid; IF e.item_version<>i.version THEN RAISE EXCEPTION 'SF_VERSION_CONFLICT'; END IF; RETURN to_jsonb(e); END IF;
 PERFORM sf_private.expect_version(i.version,p->'expected_version');
 IF i.date_mode='unknown' OR (i.type='event' AND i.date_mode='datetime' AND i.end_at IS NULL) THEN RAISE EXCEPTION 'SF_CALENDAR_DATE_REQUIRED'; END IF;
 INSERT INTO sf.calendar_exports(household_id,item_id,item_version,user_id,mode,calendar_uid,snapshot,platform,state,handed_off_at)
 VALUES(i.household_id,i.id,i.version,sf_private.actor_id(),'ics',i.calendar_uid::text||'@schoolflow',jsonb_build_object('id',i.id,'version',i.version,'title',i.title,'type',i.type,'date_mode',i.date_mode,'due_date',i.due_date,'due_time',i.due_time,'start_date',i.start_date,'end_date',i.end_date,'start_at',i.start_at,'end_at',i.end_at,'timezone',i.timezone),'web','handed_off',now()) RETURNING * INTO e;
 PERFORM sf_private.idem_put('prepare_calendar_export',p,i.household_id,jsonb_build_object('id',e.id));
 RETURN to_jsonb(e);
END $$;
CREATE FUNCTION sf_private.recent_proof(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u uuid; authenticated_at timestamptz; proof sf_private.recent_proofs; target uuid:=(p->>'target_id')::uuid; purpose_name text:=p->>'purpose';
BEGIN
 u:=sf_private.require_actor(); authenticated_at:=nullif(current_setting('app.authenticated_at',true),'')::timestamptz;
 IF authenticated_at IS NULL OR authenticated_at<now()-interval '10 minutes' OR authenticated_at>now()+interval '30 seconds' THEN RAISE EXCEPTION 'SF_RECENT_AUTH_REQUIRED'; END IF;
 IF purpose_name='delete_account' THEN IF target<>u THEN RAISE EXCEPTION 'SF_NOT_FOUND'; END IF;
 ELSIF purpose_name='delete_household' THEN IF NOT sf_private.is_owner(target) THEN RAISE EXCEPTION 'SF_NOT_FOUND'; END IF;
 ELSE RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 INSERT INTO sf_private.recent_proofs(user_id,session_id,purpose,target_id,expires_at) VALUES(u,sf_private.session_id(),purpose_name,target,authenticated_at+interval '10 minutes') RETURNING * INTO proof;
 RETURN jsonb_build_object('id',proof.id,'expires_at',proof.expires_at);
END $$;
CREATE FUNCTION sf_private.logout_session(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u uuid; created timestamptz;
BEGIN
 u:=sf_private.require_actor(); SELECT created_at INTO created FROM auth.sessions WHERE id=sf_private.session_id();
 INSERT INTO sf.revoked_sessions(session_id,user_id,session_created_at,expires_at,reason) VALUES(sf_private.session_id(),u,created,created+interval '30 days','logout') ON CONFLICT DO NOTHING;
 RETURN jsonb_build_object('logged_out',true);
END $$;
CREATE FUNCTION sf_private.record_analytics(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u uuid;
BEGIN
 u:=sf_private.require_actor();
 IF NOT EXISTS(SELECT 1 FROM sf.consents WHERE user_id=u AND purpose='optional_analytics' AND accepted) THEN RETURN jsonb_build_object('recorded',false); END IF;
 IF p->>'event' NOT IN ('import_started','review_opened','item_confirmed','calendar_handoff') OR (SELECT count(*) FROM jsonb_object_keys(p))<>1 THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 INSERT INTO sf_private.analytics_events(user_id,event) VALUES(u,p->>'event');
 RETURN jsonb_build_object('recorded',true);
END $$;
CREATE FUNCTION sf_private.enqueue_deletion(scope_name text,target uuid,epoch bigint,h uuid,doc_ids jsonb,item_ids jsonb,actor uuid) RETURNS uuid LANGUAGE plpgsql SET search_path='' AS $$
DECLARE keys jsonb; deletion_id uuid;
BEGIN
 SELECT coalesce(jsonb_agg(DISTINCT key),'[]') INTO keys FROM (
  SELECT page.object_key AS key FROM sf.document_pages page WHERE page.document_id IN(SELECT (value#>>'{}')::uuid FROM jsonb_array_elements(doc_ids))
  UNION SELECT page.thumbnail_key FROM sf.document_pages page WHERE page.document_id IN(SELECT (value#>>'{}')::uuid FROM jsonb_array_elements(doc_ids))
  UNION SELECT f->>'object_key' FROM sf.documents d CROSS JOIN LATERAL jsonb_array_elements(d.upload_manifest) f WHERE d.id IN(SELECT (value#>>'{}')::uuid FROM jsonb_array_elements(doc_ids))
 ) objects WHERE key IS NOT NULL;
 INSERT INTO sf.deletion_jobs(household_id,requested_by,scope,target_id,target_epoch,targets)
 VALUES(h,actor,scope_name,target,epoch,jsonb_build_object('document_ids',doc_ids,'item_ids',item_ids,'object_keys',keys)||CASE WHEN scope_name='account' THEN jsonb_build_object('auth_user_id',actor) ELSE '{}'::jsonb END)
 ON CONFLICT(scope,target_id,target_epoch) DO UPDATE SET target_epoch=excluded.target_epoch RETURNING id INTO deletion_id;
 INSERT INTO sf.outbox_events(household_id,topic,aggregate_id,event_key,payload) VALUES(h,'deletion',deletion_id,deletion_id||':delete',jsonb_build_object('deletion_id',deletion_id)) ON CONFLICT DO NOTHING;
 RETURN deletion_id;
END $$;
CREATE FUNCTION sf_private.tombstone_documents(ids jsonb) RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE d record;
BEGIN
 FOR d IN SELECT id FROM sf.documents WHERE id IN(SELECT (value#>>'{}')::uuid FROM jsonb_array_elements(ids)) AND deleted_at IS NULL LOOP
  PERFORM sf_private.stop_jobs(d.id,'DELETED');
  UPDATE sf.documents SET state='deleting',original_state='deleting',deleted_at=now(),deletion_epoch=deletion_epoch+1 WHERE id=d.id;
  UPDATE sf.action_items SET source_state='deleted' WHERE source_document_id=d.id AND deleted_at IS NULL;
 END LOOP;
END $$;
CREATE FUNCTION sf_private.request_deletion(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u uuid; target uuid:=(p->>'target_id')::uuid; scope_name text:=p->>'scope'; h uuid; epoch bigint; d sf.documents; i sf.action_items; hh sf.households; profile sf.profiles; proof sf_private.recent_proofs; docs jsonb:='[]'; items jsonb:='[]'; r jsonb; deletion_id uuid;
BEGIN
 u:=sf_private.require_actor(); r:=sf_private.idem_get('request_deletion',p);
 IF r IS NOT NULL THEN RETURN r; END IF;
 IF scope_name IN ('original','document_and_items') THEN
  d:=sf_private.require_document(target); h:=d.household_id; PERFORM sf_private.expect_version(d.version,p->'expected_version');
  docs:=jsonb_build_array(d.id); epoch:=d.deletion_epoch+1;
  IF scope_name='document_and_items' THEN SELECT coalesce(jsonb_agg(id),'[]') INTO items FROM sf.action_items WHERE source_document_id=d.id AND deleted_at IS NULL; END IF;
 ELSIF scope_name='item' THEN
  SELECT * INTO i FROM sf.action_items WHERE id=target;
  IF NOT FOUND OR NOT sf_private.can_read_item(i.household_id,i.id) THEN RAISE EXCEPTION 'SF_NOT_FOUND'; END IF;
  h:=sf_private.require_household(i.household_id); PERFORM sf_private.expect_version(i.version,p->'expected_version');
  items:=jsonb_build_array(i.id); epoch:=i.deletion_epoch+1;
 ELSIF scope_name='household' THEN
  h:=sf_private.require_household(target); IF NOT sf_private.is_owner(h) THEN RAISE EXCEPTION 'SF_NOT_FOUND'; END IF;
  SELECT * INTO hh FROM sf.households WHERE id=h; PERFORM sf_private.expect_version(hh.version,p->'expected_version');
  SELECT * INTO proof FROM sf_private.recent_proofs WHERE id=(p->>'recent_proof')::uuid AND user_id=u AND session_id=sf_private.session_id() AND purpose='delete_household' AND target_id=h AND expires_at>now() AND (used_request_key IS NULL OR used_request_key=(p->>'idempotency_key')::uuid) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SF_RECENT_AUTH_REQUIRED'; END IF;
  UPDATE sf_private.recent_proofs SET used_request_key=(p->>'idempotency_key')::uuid WHERE id=proof.id;
  SELECT coalesce(jsonb_agg(id),'[]') INTO docs FROM sf.documents WHERE household_id=h AND deleted_at IS NULL;
  SELECT coalesce(jsonb_agg(id),'[]') INTO items FROM sf.action_items WHERE household_id=h AND deleted_at IS NULL;
  epoch:=hh.deletion_epoch+1;
 ELSIF scope_name='account' THEN
  IF target<>u THEN RAISE EXCEPTION 'SF_NOT_FOUND'; END IF;
  SELECT * INTO profile FROM sf.profiles WHERE id=u; PERFORM sf_private.expect_version(profile.version,p->'expected_version');
  SELECT * INTO proof FROM sf_private.recent_proofs WHERE id=(p->>'recent_proof')::uuid AND user_id=u AND session_id=sf_private.session_id() AND purpose='delete_account' AND target_id=u AND expires_at>now() AND (used_request_key IS NULL OR used_request_key=(p->>'idempotency_key')::uuid) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SF_RECENT_AUTH_REQUIRED'; END IF;
  SELECT household_id INTO h FROM sf.household_memberships WHERE user_id=u AND state='active';
  IF h IS NOT NULL THEN
   RAISE EXCEPTION 'SF_OWNERSHIP_TRANSFER_REQUIRED';
  END IF;
  UPDATE sf_private.recent_proofs SET used_request_key=(p->>'idempotency_key')::uuid WHERE id=proof.id;
  epoch:=profile.deletion_epoch+1;
 ELSE RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 -- Capture keys before removing any references; tombstone visibility and queue atomically.
 deletion_id:=sf_private.enqueue_deletion(scope_name,target,epoch,h,docs,items,u);
 PERFORM sf_private.tombstone_documents(docs);
 UPDATE sf.action_items SET deleted_at=now(),deletion_epoch=deletion_epoch+1 WHERE id IN(SELECT (value#>>'{}')::uuid FROM jsonb_array_elements(items)) AND deleted_at IS NULL;
 SELECT jsonb_build_object('id',dj.id,'state',dj.state,'access_revoked',true,'scope',dj.scope,'target_id',dj.target_id,'requested_at',dj.requested_at,'active_purge_due_at',dj.active_purge_due_at,'backup_expiry_due_at',dj.backup_expiry_due_at,'completed_at',dj.completed_at) INTO r FROM sf.deletion_jobs dj WHERE dj.id=deletion_id;
 PERFORM sf_private.idem_put('request_deletion',p,h,r); PERFORM sf_private.audit('request_deletion',h,target);
 IF scope_name='household' THEN
  UPDATE sf.households SET state='deleting',deletion_epoch=deletion_epoch+1,deleted_at=now() WHERE id=h;
  UPDATE sf.household_memberships SET state='left',left_at=now(),anonymized_before=now(),membership_epoch=membership_epoch+1 WHERE household_id=h AND state='active';
 END IF;
 IF scope_name='account' THEN
  UPDATE sf.profiles SET state='deleting',session_invalid_before=now(),deletion_epoch=epoch,deleted_at=now() WHERE id=u;
 END IF;
 RETURN r;
END $$;
CREATE FUNCTION sf_private.list_deletions() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
 SELECT coalesce(jsonb_agg(to_jsonb(d)),'[]') INTO result FROM (SELECT * FROM sf.deletion_jobs WHERE (state IN ('queued','retry_wait','running') OR (state='completed' AND backup_expiry_due_at>now())) AND next_attempt_at<=now() ORDER BY CASE WHEN state='completed' THEN 1 ELSE 0 END,next_attempt_at,requested_at LIMIT 20) d;
 RETURN result;
END $$;
CREATE FUNCTION sf_private.purge_targets(deletion_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE d sf.deletion_jobs; doc_ids uuid[]; item_ids uuid[];
BEGIN
 PERFORM sf_private.lock_domain(); SELECT * INTO d FROM sf.deletion_jobs WHERE id=deletion_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SF_NOT_FOUND'; END IF;
 IF d.state='completed' THEN UPDATE sf.deletion_jobs SET next_attempt_at=now()+interval '1 hour' WHERE id=d.id; RETURN to_jsonb(d); END IF;
 SELECT array_agg((value#>>'{}')::uuid) INTO doc_ids FROM jsonb_array_elements(d.targets->'document_ids');
 SELECT array_agg((value#>>'{}')::uuid) INTO item_ids FROM jsonb_array_elements(d.targets->'item_ids');
 UPDATE sf.action_items SET source_document_id=NULL,source_candidate_id=NULL,source_state='deleted' WHERE source_document_id=ANY(doc_ids);
 UPDATE sf.item_evidence SET source_document_id=NULL,source_deleted=true WHERE source_document_id=ANY(doc_ids);
 DELETE FROM sf.extraction_candidates WHERE document_id=ANY(doc_ids);
 DELETE FROM sf.document_pages WHERE document_id=ANY(doc_ids);
 UPDATE sf.documents SET upload_manifest='[]',selected_pages='[]',title='削除済み資料',issuer=NULL,issue_date=NULL,content_sha256=NULL,selection_sha256=NULL,state='deleted',original_state='deleted',raw_purged_at=now() WHERE id=ANY(doc_ids);
 DELETE FROM sf.calendar_exports WHERE item_id=ANY(item_ids);
 DELETE FROM sf.item_revisions WHERE item_id=ANY(item_ids);
 DELETE FROM sf.item_evidence WHERE item_id=ANY(item_ids);
 DELETE FROM sf.item_checklist_entries WHERE item_id=ANY(item_ids);
 DELETE FROM sf.item_children WHERE item_id=ANY(item_ids);
 UPDATE sf.action_items SET title='削除済み項目',description=NULL,condition_text=NULL,date_expression=NULL,date_mode='unknown',due_date=NULL,due_time=NULL,start_date=NULL,end_date=NULL,start_at=NULL,end_at=NULL,required_on=NULL,prepare_on=NULL,amount_jpy=NULL,payment_method_note=NULL,acknowledged_issues='[]',initial_payload_hash=NULL WHERE id=ANY(item_ids);
 IF d.scope='account' THEN
  DELETE FROM sf_private.analytics_events WHERE user_id=d.target_id;
  DELETE FROM sf.consents WHERE user_id=d.target_id;
  DELETE FROM sf.api_idempotency WHERE actor_id=d.target_id;
  DELETE FROM sf_private.recent_proofs WHERE user_id=d.target_id;
  UPDATE sf.profiles SET auth_user_id=NULL,display_name='削除済み',state='deleted' WHERE id=d.target_id;
  UPDATE sf.households SET name='削除済み家庭',state='deleted' WHERE id=d.household_id;
 END IF;
 IF d.scope='household' THEN UPDATE sf.households SET name='削除済み家庭',state='deleted' WHERE id=d.target_id; END IF;
 UPDATE sf.deletion_jobs SET state='completed',completed_at=now(),next_attempt_at=now()+interval '1 hour',attempt_count=attempt_count+1,targets=jsonb_build_object('document_ids',coalesce(to_jsonb(doc_ids),'[]'),'item_ids',coalesce(to_jsonb(item_ids),'[]'),'object_keys','[]'::jsonb) WHERE id=d.id RETURNING * INTO d;
 RETURN to_jsonb(d);
END $$;
CREATE FUNCTION sf_private.claim_outbox() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE e sf.outbox_events; result jsonb:='[]';
BEGIN
 PERFORM sf_private.lock_domain();
 FOR e IN SELECT * FROM sf.outbox_events WHERE ((state IN ('pending','failed') AND next_attempt_at<=now()) OR (state='dispatching' AND lease_until<=now())) ORDER BY created_at LIMIT 20 FOR UPDATE SKIP LOCKED LOOP
  UPDATE sf.outbox_events SET state='dispatching',lease_token=gen_random_uuid(),lease_until=now()+interval '60 seconds',dispatch_attempts=dispatch_attempts+1 WHERE id=e.id RETURNING * INTO e;
  result:=result||jsonb_build_array(to_jsonb(e));
 END LOOP;
 RETURN result;
END $$;
CREATE FUNCTION sf_private.ack_outbox(event_id uuid,token uuid,delivered boolean) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM sf_private.lock_domain();
 UPDATE sf.outbox_events SET state=CASE WHEN delivered THEN 'dispatched' ELSE 'failed' END,dispatched_at=CASE WHEN delivered THEN now() END,next_attempt_at=now()+interval '1 minute',lease_token=NULL WHERE id=event_id AND lease_token=token AND state='dispatching';
 RETURN FOUND;
END $$;
CREATE FUNCTION sf_private.maintenance() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j sf.extraction_jobs; d sf.documents; i sf.action_items; recovered int:=0; expired int:=0; deletion_id uuid;
BEGIN
 PERFORM sf_private.lock_domain();
 FOR j IN SELECT * FROM sf.extraction_jobs WHERE state='running' AND lease_until<=now() FOR UPDATE LOOP
  PERFORM sf_private.fail_attempt(j.id,j.lease_token,'LEASE_EXPIRED',true); recovered:=recovered+1;
 END LOOP;
 FOR j IN SELECT * FROM sf.extraction_jobs WHERE state IN ('queued','retry_wait') FOR UPDATE LOOP
  IF NOT sf_private.job_live(j) THEN
   UPDATE sf.extraction_jobs SET state='cancelled',error_code='STALE_AUTHORITY',finished_at=now() WHERE id=j.id;
   PERFORM sf_private.settle_usage(j.id,false); PERFORM sf_private.release_unstarted_cost(j.id);
   UPDATE sf.documents SET state='cancelled' WHERE id=j.document_id AND state IN ('queued','processing');
  END IF;
 END LOOP;
 FOR d IN SELECT * FROM sf.documents WHERE deleted_at IS NULL AND ((state IN ('uploading','ready') AND upload_expires_at<=now()) OR (visibility='private' AND draft_expires_at<=now()) OR (original_state='available' AND original_expires_at<=now())) FOR UPDATE LOOP
  deletion_id:=sf_private.enqueue_deletion('retention',d.id,d.deletion_epoch+1,d.household_id,jsonb_build_array(d.id),'[]',NULL);
  PERFORM sf_private.tombstone_documents(jsonb_build_array(d.id)); expired:=expired+1;
 END LOOP;
 FOR i IN SELECT * FROM sf.action_items WHERE deleted_at IS NULL AND retention_until<=now() FOR UPDATE LOOP
  deletion_id:=sf_private.enqueue_deletion('item',i.id,i.deletion_epoch+1,i.household_id,'[]',jsonb_build_array(i.id),NULL);
  UPDATE sf.action_items SET deleted_at=now(),deletion_epoch=deletion_epoch+1 WHERE id=i.id; expired:=expired+1;
 END LOOP;
 DELETE FROM sf.item_revisions WHERE expires_at<=now(); DELETE FROM sf.audit_events WHERE expires_at<=now();
 DELETE FROM sf_private.analytics_events WHERE expires_at<=now(); DELETE FROM sf.api_idempotency WHERE expires_at<=now();
 DELETE FROM sf.revoked_sessions WHERE expires_at<=now(); DELETE FROM sf_private.recent_proofs WHERE expires_at<=now();
 RETURN jsonb_build_object('leases_recovered',recovered,'retention_enqueued',expired);
END $$;

-- Own all reviewed functions with the NOLOGIN capability role. Functions are default-deny.
GRANT CREATE ON SCHEMA sf_private TO sf_ops;
DO $$ DECLARE f record; BEGIN
 FOR f IN SELECT p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='sf_private' LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sf_ops',f.signature);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,sf_api,sf_worker',f.signature);
 END LOOP;
END $$;
REVOKE CREATE ON SCHEMA sf_private FROM sf_ops;
GRANT EXECUTE ON FUNCTION sf_private.actor_id(),sf_private.session_id(),sf_private.actor_is_active(),sf_private.is_member(uuid),sf_private.is_owner(uuid),sf_private.can_read_document(uuid,uuid),sf_private.can_read_original(uuid,uuid),sf_private.is_document_importer(uuid,uuid),sf_private.can_read_item(uuid,uuid),sf_private.can_read_profile(uuid) TO sf_api;
GRANT EXECUTE ON FUNCTION sf_private.bootstrap_profile(jsonb),sf_private.create_household(jsonb),sf_private.update_consent(jsonb),sf_private.register_document(jsonb),sf_private.claim_upload(jsonb),sf_private.finalize_upload(jsonb),sf_private.request_extraction(jsonb),sf_private.cancel_extraction(jsonb),sf_private.confirm_candidates(jsonb),sf_private.create_manual_item(jsonb),sf_private.update_item(jsonb),sf_private.prepare_calendar_export(jsonb),sf_private.recent_proof(jsonb),sf_private.request_deletion(jsonb),sf_private.logout_session(jsonb),sf_private.record_analytics(jsonb) TO sf_api;
GRANT EXECUTE ON FUNCTION sf_private.claim_attempt(uuid),sf_private.validate_attempt(uuid,uuid),sf_private.store_normalized_pages(uuid,uuid,jsonb,text,text),sf_private.mark_raw_purged(uuid,uuid),sf_private.start_external_attempt(uuid,uuid),sf_private.settle_cost(uuid,int,bigint,jsonb),sf_private.finish_attempt(uuid,uuid,jsonb),sf_private.fail_attempt(uuid,uuid,text,boolean),sf_private.claim_outbox(),sf_private.ack_outbox(uuid,uuid,boolean),sf_private.maintenance(),sf_private.list_deletions(),sf_private.purge_targets(uuid) TO sf_worker;
COMMIT;
