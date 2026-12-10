BEGIN;
CREATE FUNCTION sf_private.update_profile(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE profile sf.profiles; r jsonb;
BEGIN
 PERFORM sf_private.require_actor(); SELECT * INTO profile FROM sf.profiles WHERE id=sf_private.actor_id(); r:=sf_private.idem_get('update_profile',p);
 IF r IS NOT NULL THEN RETURN to_jsonb(profile); END IF;
 PERFORM sf_private.expect_version(profile.version,p->'expected_version');
 IF coalesce(length(trim(p->>'display_name')),0) NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 UPDATE sf.profiles SET display_name=trim(p->>'display_name') WHERE id=profile.id RETURNING * INTO profile;
 PERFORM sf_private.idem_put('update_profile',p,NULL,jsonb_build_object('id',profile.id)); RETURN to_jsonb(profile);
END $$;
CREATE FUNCTION sf_private.set_page_selections(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE d sf.documents; r jsonb; selections jsonb:=coalesce(p->'selected_pages',p->'selections'); sel jsonb;
BEGIN
 d:=sf_private.require_document((p->>'document_id')::uuid); r:=sf_private.idem_get('set_page_selections',p);
 IF r IS NOT NULL THEN RETURN to_jsonb(d); END IF;
 PERFORM sf_private.expect_version(d.version,p->'expected_version');
 IF d.state<>'ready' OR d.current_generation<>0 OR jsonb_typeof(selections)<>'array' OR jsonb_array_length(selections) NOT BETWEEN 1 AND 5 THEN RAISE EXCEPTION 'SF_INVALID_STATE'; END IF;
 FOR sel IN SELECT value FROM jsonb_array_elements(selections) LOOP
  IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(d.upload_manifest) f WHERE f->>'file_key'=sel->>'file_key' AND (f->>'mime_type'='application/pdf' OR (sel->>'source_page_number')::int=1)) OR (sel->>'source_page_number')::int NOT BETWEEN 1 AND 50 OR coalesce((sel->>'rotation')::int,0) NOT IN (0,90,180,270) THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 END LOOP;
 IF (SELECT count(DISTINCT (value->>'file_key',value->>'source_page_number')) FROM jsonb_array_elements(selections))<>jsonb_array_length(selections) THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 UPDATE sf.documents SET selected_pages=selections,selected_page_count=jsonb_array_length(selections) WHERE id=d.id RETURNING * INTO d;
 PERFORM sf_private.idem_put('set_page_selections',p,d.household_id,jsonb_build_object('id',d.id)); RETURN to_jsonb(d);
END $$;
CREATE FUNCTION sf_private.update_document_metadata(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE d sf.documents; r jsonb;
BEGIN
 d:=sf_private.require_document((p->>'document_id')::uuid); r:=sf_private.idem_get('update_document_metadata',p);
 IF r IS NOT NULL THEN RETURN to_jsonb(d); END IF;
 PERFORM sf_private.expect_version(d.version,p->'expected_version');
 IF coalesce(length(trim(p->>'title')),0) NOT BETWEEN 1 AND 120 THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 UPDATE sf.documents SET title=trim(p->>'title'),issuer=p->>'issuer',issue_date=(p->>'issue_date')::date WHERE id=d.id RETURNING * INTO d;
 PERFORM sf_private.idem_put('update_document_metadata',p,d.household_id,jsonb_build_object('id',d.id)); RETURN to_jsonb(d);
END $$;
CREATE FUNCTION sf_private.update_candidate(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE d sf.documents; c sf.extraction_candidates; r jsonb; v jsonb:=coalesce(p->'payload',p->'value');
BEGIN
 PERFORM sf_private.require_actor(); SELECT * INTO c FROM sf.extraction_candidates WHERE id=(p->>'candidate_id')::uuid;
 IF NOT FOUND THEN RAISE EXCEPTION 'SF_NOT_FOUND'; END IF;
 d:=sf_private.require_document(c.document_id); r:=sf_private.idem_get('update_candidate',p);
 IF r IS NOT NULL THEN RETURN to_jsonb(c); END IF;
 PERFORM sf_private.expect_version(c.version,p->'expected_version');
 IF c.review_state='discarded' OR jsonb_array_length(c.confirmed_variants)>0 OR NOT EXISTS(SELECT 1 FROM sf.extraction_jobs WHERE id=c.job_id AND generation=d.current_generation AND state='succeeded') THEN RAISE EXCEPTION 'SF_INVALID_STATE'; END IF;
 IF jsonb_typeof(v)<>'object' OR coalesce(length(v->>'title'),0) NOT BETWEEN 1 AND 120 OR jsonb_array_length(coalesce(p->'draft_variants','[]'))>0 THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 UPDATE sf.extraction_candidates SET edited_payload=v WHERE id=c.id RETURNING * INTO c;
 PERFORM sf_private.idem_put('update_candidate',p,d.household_id,jsonb_build_object('id',c.id)); RETURN to_jsonb(c);
END $$;
CREATE FUNCTION sf_private.discard_candidate(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE d sf.documents; c sf.extraction_candidates; r jsonb;
BEGIN
 PERFORM sf_private.require_actor(); SELECT * INTO c FROM sf.extraction_candidates WHERE id=(p->>'candidate_id')::uuid;
 IF NOT FOUND THEN RAISE EXCEPTION 'SF_NOT_FOUND'; END IF;
 d:=sf_private.require_document(c.document_id); r:=sf_private.idem_get('discard_candidate',p);
 IF r IS NOT NULL THEN RETURN to_jsonb(c); END IF;
 PERFORM sf_private.expect_version(c.version,p->'expected_version');
 IF jsonb_array_length(c.confirmed_variants)>0 THEN RAISE EXCEPTION 'SF_CANDIDATE_ALREADY_CONFIRMED'; END IF;
 UPDATE sf.extraction_candidates SET review_state='discarded' WHERE id=c.id RETURNING * INTO c;
 PERFORM sf_private.idem_put('discard_candidate',p,d.household_id,jsonb_build_object('id',c.id)); RETURN to_jsonb(c);
END $$;
CREATE FUNCTION sf_private.create_manual_candidate(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE d sf.documents; c sf.extraction_candidates; r jsonb; v jsonb:=coalesce(p->'payload',p->'value'); j sf.extraction_jobs; next_index int;
BEGIN
 d:=sf_private.require_document((p->>'document_id')::uuid); r:=sf_private.idem_get('create_manual_candidate',p);
 IF r IS NOT NULL THEN SELECT * INTO c FROM sf.extraction_candidates WHERE id=(r->>'id')::uuid; RETURN to_jsonb(c); END IF;
 IF d.state NOT IN ('review_required','confirmed') THEN RAISE EXCEPTION 'SF_INVALID_STATE'; END IF;
 SELECT * INTO j FROM sf.extraction_jobs WHERE document_id=d.id AND generation=d.current_generation AND state='succeeded';
 IF NOT FOUND THEN RAISE EXCEPTION 'SF_INVALID_STATE'; END IF;
 IF jsonb_typeof(v)<>'object' OR coalesce(length(v->>'title'),0) NOT BETWEEN 1 AND 120 OR (SELECT coalesce(sum(length(value->>'excerpt')),0) FROM jsonb_array_elements(coalesce(p->'evidence','[]')))>500 THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 SELECT * INTO c FROM sf.extraction_candidates WHERE document_id=d.id AND client_candidate_key=(p->>'client_candidate_key')::uuid;
 IF FOUND THEN RAISE EXCEPTION 'SF_CANDIDATE_KEY_EXISTS'; END IF;
 SELECT coalesce(max(candidate_index),0)+1 INTO next_index FROM sf.extraction_candidates WHERE job_id=j.id;
 IF next_index>50 THEN RAISE EXCEPTION 'SF_LIMIT_CANDIDATES'; END IF;
 INSERT INTO sf.extraction_candidates(household_id,job_id,document_id,candidate_index,origin,client_candidate_key,payload,edited_payload)
 VALUES(d.household_id,j.id,d.id,next_index,'manual',(p->>'client_candidate_key')::uuid,v||jsonb_build_object('evidence',coalesce(p->'evidence','[]'),'inference_flags','[]'::jsonb),v) RETURNING * INTO c;
 PERFORM sf_private.idem_put('create_manual_candidate',p,d.household_id,jsonb_build_object('id',c.id)); RETURN to_jsonb(c);
END $$;
CREATE OR REPLACE FUNCTION sf_private.prepare_calendar_export(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE i sf.action_items; e sf.calendar_exports; r jsonb; options jsonb:=coalesce(p->'options','{}'); snapshot jsonb; sd date; ed date; sa timestamptz; ea timestamptz; all_day boolean;
BEGIN
 PERFORM sf_private.require_actor(); SELECT * INTO i FROM sf.action_items WHERE id=(p->>'item_id')::uuid;
 IF NOT FOUND OR NOT sf_private.can_read_item(i.household_id,i.id) THEN RAISE EXCEPTION 'SF_NOT_FOUND'; END IF;
 PERFORM sf_private.require_household(i.household_id); r:=sf_private.idem_get('prepare_calendar_export',p);
 IF r IS NOT NULL THEN SELECT * INTO e FROM sf.calendar_exports WHERE id=(r->>'id')::uuid; IF e.item_version<>i.version THEN RAISE EXCEPTION 'SF_VERSION_CONFLICT'; END IF; RETURN to_jsonb(e); END IF;
 PERFORM sf_private.expect_version(i.version,p->'expected_version');
 IF coalesce(p->>'mode','ics')<>'ics' THEN RAISE EXCEPTION 'SF_P1_REQUIRED'; END IF;
 IF EXISTS(SELECT 1 FROM sf.calendar_exports WHERE item_id=i.id AND user_id=sf_private.actor_id()) AND NOT coalesce((p->>'acknowledge_duplicate_possible')::boolean,false) THEN RAISE EXCEPTION 'SF_DUPLICATE_ACK_REQUIRED'; END IF;
 IF i.date_mode='unknown' THEN RAISE EXCEPTION 'SF_CALENDAR_DATE_REQUIRED'; END IF;
 all_day:=i.date_mode='date' OR options->>'presentation'='all_day';
 IF all_day THEN
  sd:=CASE WHEN i.type='event' THEN coalesce(i.start_date,(i.start_at AT TIME ZONE 'Asia/Tokyo')::date) ELSE i.due_date END;
  ed:=coalesce((options->>'confirmed_end_date')::date,i.end_date,sd);
  IF sd IS NULL OR ed<sd THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 ELSE
  sa:=CASE WHEN i.type='event' THEN i.start_at ELSE (i.due_date+i.due_time) AT TIME ZONE 'Asia/Tokyo' END;
  ea:=coalesce((options->>'confirmed_end_at')::timestamptz,i.end_at);
  IF sa IS NULL OR ea IS NULL OR ea<=sa THEN RAISE EXCEPTION 'SF_CALENDAR_DATE_REQUIRED'; END IF;
 END IF;
 IF length(coalesce(options->>'title',i.title)) NOT BETWEEN 1 AND 120 OR length(coalesce(options->>'notes',''))>500 THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 snapshot:=jsonb_build_object('item_id',i.id,'item_version',i.version,'title',coalesce(options->>'title',i.title),'all_day',all_day,'start_date',sd,'end_date_exclusive',ed+1,'start_at',sa,'end_at',ea,'timezone','Asia/Tokyo','location',NULL,'notes',coalesce(options->>'notes',''),'requires_end_confirmation',false);
 INSERT INTO sf.calendar_exports(household_id,item_id,item_version,user_id,mode,calendar_uid,snapshot,platform)
 VALUES(i.household_id,i.id,i.version,sf_private.actor_id(),'ics',i.calendar_uid::text||'@schoolflow',snapshot,coalesce(p->>'platform','web')) RETURNING * INTO e;
 PERFORM sf_private.idem_put('prepare_calendar_export',p,i.household_id,jsonb_build_object('id',e.id)); RETURN to_jsonb(e);
END $$;
CREATE FUNCTION sf_private.record_calendar_result(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE e sf.calendar_exports; r jsonb;
BEGIN
 PERFORM sf_private.require_actor(); SELECT * INTO e FROM sf.calendar_exports WHERE id=(p->>'export_id')::uuid AND user_id=sf_private.actor_id();
 IF NOT FOUND OR NOT sf_private.can_read_item(e.household_id,e.item_id) THEN RAISE EXCEPTION 'SF_NOT_FOUND'; END IF;
 r:=sf_private.idem_get('record_calendar_result',p); IF r IS NOT NULL THEN RETURN to_jsonb(e); END IF;
 PERFORM sf_private.expect_version(e.version,p->'expected_version');
 IF p->>'result' NOT IN ('handed_off','cancelled','unknown') THEN RAISE EXCEPTION 'SF_CALENDAR_SAVE_UNVERIFIED'; END IF;
 UPDATE sf.calendar_exports SET state=p->>'result',handed_off_at=CASE WHEN p->>'result'='handed_off' THEN now() ELSE handed_off_at END WHERE id=e.id RETURNING * INTO e;
 PERFORM sf_private.idem_put('record_calendar_result',p,e.household_id,jsonb_build_object('id',e.id)); RETURN to_jsonb(e);
END $$;
CREATE FUNCTION sf_private.get_deletion_status(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE d sf.deletion_jobs;
BEGIN
 PERFORM sf_private.require_actor(); SELECT * INTO d FROM sf.deletion_jobs WHERE id=(p->>'deletion_id')::uuid AND requested_by=sf_private.actor_id();
 IF NOT FOUND THEN RAISE EXCEPTION 'SF_NOT_FOUND'; END IF;
 RETURN jsonb_build_object('id',d.id,'scope',d.scope,'target_id',d.target_id,'state',d.state,'requested_at',d.requested_at,'active_purge_due_at',d.active_purge_due_at,'backup_expiry_due_at',d.backup_expiry_due_at,'completed_at',d.completed_at);
END $$;
CREATE FUNCTION sf_private.usage_snapshot(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE h uuid; period sf.usage_periods; daily sf.daily_attempt_counters; budget sf.service_budgets;
BEGIN
 h:=sf_private.require_household((p->>'household_id')::uuid);
 SELECT * INTO period FROM sf.usage_periods WHERE household_id=h ORDER BY starts_at DESC LIMIT 1;
 SELECT * INTO daily FROM sf.daily_attempt_counters WHERE household_id=h AND local_date=(now() AT TIME ZONE 'Asia/Tokyo')::date;
 SELECT * INTO budget FROM sf.service_budgets WHERE period_start=date_trunc('month',now() AT TIME ZONE 'Asia/Tokyo')::date;
 RETURN jsonb_build_object('period',to_jsonb(period),'daily_attempts',coalesce(daily.started_attempts,0),'daily_attempt_limit',coalesce(daily.attempt_limit,20),
 'pending_uploads',(SELECT count(*) FROM sf.documents WHERE household_id=h AND state IN ('uploading','ready') AND deleted_at IS NULL),
 'active_jobs',(SELECT count(*) FROM sf.extraction_jobs WHERE household_id=h AND state IN ('queued','running','retry_wait')),
 'ai_enabled',coalesce(budget.ai_enabled,true) AND coalesce(budget.spent_micros+budget.reserved_micros<budget.budget_micros,true));
END $$;
GRANT CREATE ON SCHEMA sf_private TO sf_ops;
DO $$ DECLARE f record; BEGIN
 FOR f IN SELECT p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='sf_private' AND p.proname IN ('update_profile','set_page_selections','update_document_metadata','update_candidate','discard_candidate','create_manual_candidate','prepare_calendar_export','record_calendar_result','get_deletion_status','usage_snapshot') LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sf_ops',f.signature);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,sf_worker',f.signature);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO sf_api',f.signature);
 END LOOP;
END $$;
REVOKE CREATE ON SCHEMA sf_private FROM sf_ops;
COMMIT;
