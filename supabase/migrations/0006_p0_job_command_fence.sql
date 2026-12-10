-- Bind job-specific mutations to their observed generation and version.
BEGIN;
CREATE OR REPLACE FUNCTION sf_private.request_extraction(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE d sf.documents; c sf.consents; config sf_private.runtime_settings; period sf.usage_periods; j sf.extraction_jobs; r jsonb; units int:=1; pages int; me sf.household_memberships; hh sf.households; free_retry boolean:=false; target_job sf.extraction_jobs;
BEGIN
 d:=sf_private.require_document((p->>'document_id')::uuid); r:=sf_private.idem_get('request_extraction',p);
 IF r IS NOT NULL THEN SELECT * INTO j FROM sf.extraction_jobs WHERE id=(r->>'id')::uuid; RETURN to_jsonb(j); END IF;
 SELECT * INTO j FROM sf.extraction_jobs WHERE requested_by=sf_private.actor_id() AND household_id=d.household_id AND request_key=(p->>'request_key')::uuid;
 IF FOUND THEN
  IF j.document_id<>d.id THEN RAISE EXCEPTION 'SF_IDEMPOTENCY_CONFLICT'; END IF;
  RETURN to_jsonb(j);
 END IF;
 -- A retry is bound to the observed job, never a freshly-read document version.
 -- Exact idempotent replays returned above do not apply a second mutation.
 IF p ? 'job_id' OR p ? 'expected_job_version' THEN
  IF nullif(p->>'job_id','') IS NULL OR p->'expected_job_version' IS NULL THEN RAISE EXCEPTION 'SF_VERSION_REQUIRED'; END IF;
  SELECT * INTO target_job FROM sf.extraction_jobs WHERE id=(p->>'job_id')::uuid AND document_id=d.id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SF_NOT_FOUND'; END IF;
  IF target_job.generation<>d.current_generation THEN RAISE EXCEPTION 'SF_VERSION_CONFLICT'; END IF;
  PERFORM sf_private.expect_version(target_job.version,p->'expected_job_version');
  IF target_job.state NOT IN ('failed','cancelled') THEN RAISE EXCEPTION 'SF_INVALID_STATE'; END IF;
 ELSE
  PERFORM sf_private.expect_version(d.version,p->'expected_version');
 END IF;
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
CREATE OR REPLACE FUNCTION sf_private.cancel_extraction(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE d sf.documents; r jsonb; target_job sf.extraction_jobs;
BEGIN
 d:=sf_private.require_document((p->>'document_id')::uuid); r:=sf_private.idem_get('cancel_extraction',p);
 IF r IS NOT NULL THEN RETURN to_jsonb(d); END IF;
 IF nullif(p->>'job_id','') IS NULL OR p->'expected_job_version' IS NULL THEN RAISE EXCEPTION 'SF_VERSION_REQUIRED'; END IF;
 SELECT * INTO target_job FROM sf.extraction_jobs WHERE id=(p->>'job_id')::uuid AND document_id=d.id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SF_NOT_FOUND'; END IF;
 IF target_job.generation<>d.current_generation THEN RAISE EXCEPTION 'SF_VERSION_CONFLICT'; END IF;
 PERFORM sf_private.expect_version(target_job.version,p->'expected_job_version');
 IF target_job.state IN ('queued','running','retry_wait') THEN
  IF d.state NOT IN ('queued','processing') THEN RAISE EXCEPTION 'SF_INVALID_STATE'; END IF;
  UPDATE sf.extraction_jobs SET state='cancelled',error_code='USER_CANCELLED',finished_at=now(),lease_token=NULL WHERE id=target_job.id;
  PERFORM sf_private.settle_usage(target_job.id,false); PERFORM sf_private.release_unstarted_cost(target_job.id);
  UPDATE sf.documents SET state='cancelled' WHERE id=d.id RETURNING * INTO d;
 END IF;
 -- Re-cancelling the current terminal job is a safe no-op. An old generation
 -- only reaches here through an exact, already committed idempotent replay.
 PERFORM sf_private.idem_put('cancel_extraction',p,d.household_id,jsonb_build_object('id',d.id,'job_id',target_job.id));
 RETURN to_jsonb(d);
END $$;
COMMIT;
