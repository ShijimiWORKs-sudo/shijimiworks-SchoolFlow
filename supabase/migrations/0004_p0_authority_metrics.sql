BEGIN;
ALTER TABLE sf_private.analytics_events DROP CONSTRAINT analytics_events_event_check;
ALTER TABLE sf_private.analytics_events ADD CONSTRAINT analytics_events_event_check CHECK(event IN ('document_import_started','extraction_completed','extraction_failed','review_opened','field_corrected','item_confirmed','item_updated','calendar_exported','calendar_handoff','item_completed'));
ALTER TABLE sf_private.analytics_events ADD COLUMN event_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE sf_private.analytics_events ADD COLUMN properties jsonb NOT NULL DEFAULT '{}';
ALTER TABLE sf_private.analytics_events ADD COLUMN source text NOT NULL DEFAULT 'client' CHECK(source IN ('client','server'));
ALTER TABLE sf_private.analytics_events ADD COLUMN occurred_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE sf_private.analytics_events ADD CONSTRAINT analytics_event_dedup UNIQUE(user_id,event_id);

CREATE FUNCTION sf_private.budget_signal(budget_id uuid) RETURNS void LANGUAGE sql SET search_path='' AS $$
 INSERT INTO sf.outbox_events(topic,aggregate_id,event_key,payload)
 SELECT 'budget_warning',b.id,b.id||':warning80',jsonb_build_object('budget_id',b.id,'level','80_percent')
 FROM sf.service_budgets b WHERE b.id=budget_id AND (b.spent_micros::numeric+b.reserved_micros)*5>=b.budget_micros::numeric*4
 ON CONFLICT(event_key) DO NOTHING;
$$;

CREATE FUNCTION sf_private.required_ack(flag text,v jsonb) RETURNS text LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 CASE lower(flag)
 WHEN 'year_inferred','relative_date','weekday_mismatch','date_order_invalid' THEN RETURN 'inferred_date';
 WHEN 'date_unknown','invalid_date','relative_base_missing' THEN RETURN CASE WHEN v->>'date_mode'='unknown' THEN 'date_unknown' ELSE 'inferred_date' END;
 WHEN 'evidence_unverified' THEN RETURN 'evidence_unverified';
 WHEN 'conditional','repeating_unsupported' THEN RETURN 'conditional_item';
 WHEN 'amount_unit_unknown','amount_unknown' THEN RETURN 'amount_unknown';
 WHEN 'end_missing' THEN RETURN CASE WHEN (v->>'type'='event' AND v->>'end_date' IS NULL AND v->>'end_at' IS NULL) THEN 'end_missing' END;
 WHEN 'audience_unknown' THEN RETURN CASE WHEN v->>'scope'='unassigned' THEN 'scope_unassigned' END;
 WHEN 'prepare_after_required' THEN RETURN 'prepare_after_required';
 ELSE RAISE EXCEPTION 'SF_REVIEW_REQUIRED';
 END CASE;
END $$;
CREATE FUNCTION sf_private.analytics_server(event_name text,u uuid,props jsonb) RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM sf.consents WHERE user_id=u AND purpose='optional_analytics' AND accepted) THEN
  INSERT INTO sf_private.analytics_events(user_id,event,source,properties) VALUES(u,event_name,'server',jsonb_strip_nulls(jsonb_build_object('page_count',props->'page_count','candidate_count',props->'candidate_count','duration_ms',props->'duration_ms')));
 END IF;
END $$;
CREATE OR REPLACE FUNCTION sf_private.record_analytics(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u uuid; event_name text:=coalesce(p->>'event',p->>'name'); props jsonb:=coalesce(p->'properties','{}'); eid uuid:=coalesce((p->>'event_id')::uuid,gen_random_uuid()); occurred timestamptz:=coalesce((p->>'occurred_at')::timestamptz,now()); n int;
BEGIN
 u:=sf_private.require_actor();
 IF NOT EXISTS(SELECT 1 FROM sf.consents WHERE user_id=u AND purpose='optional_analytics' AND accepted) THEN RETURN jsonb_build_object('recorded',false); END IF;
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(p) k WHERE k NOT IN ('event','name','event_id','properties','occurred_at')) OR jsonb_typeof(props)<>'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(props) k WHERE k NOT IN ('format','page_count','candidate_count','duration_ms','field_type','error_code')) THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 IF props->>'format' IS NOT NULL AND props->>'format' NOT IN ('jpeg','png','pdf') THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 IF props->>'field_type' IS NOT NULL AND props->>'field_type' NOT IN ('date','amount','child','title','material','other') THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 IF props->>'error_code' IS NOT NULL AND props->>'error_code' NOT IN ('AUTH_REQUIRED','FORBIDDEN','NOT_FOUND','INVALID_INPUT','INVALID_DATE','INVALID_MEDIA','OCR_UNREADABLE','AI_SCHEMA_INVALID','MODEL_REFUSAL','NETWORK_FAILURE','PROVIDER_TIMEOUT','BUDGET_STOP','LIMIT_DAILY','LIMIT_ALLOWANCE','VERSION_CONFLICT','USER_CANCELLED','CONSENT_REVOKED') THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 IF (props->>'page_count')::int NOT BETWEEN 0 AND 5 OR (props->>'candidate_count')::int NOT BETWEEN 0 AND 50 OR (props->>'duration_ms')::int NOT BETWEEN 0 AND 3600000 OR occurred>now()+interval '1 day' OR occurred<now()-interval '30 days' THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 IF event_name='import_started' THEN event_name:='document_import_started'; END IF;
 -- Outcome counts are derived from committed domain state, never client claims.
 IF event_name IN ('extraction_completed','extraction_failed','item_confirmed','item_updated','item_completed') THEN RETURN jsonb_build_object('recorded',false,'server_derived',true); END IF;
 IF event_name NOT IN ('document_import_started','review_opened','field_corrected','calendar_exported','calendar_handoff') THEN RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 INSERT INTO sf_private.analytics_events(user_id,event,event_id,properties,occurred_at,source) VALUES(u,event_name,eid,props,occurred,'client') ON CONFLICT(user_id,event_id) DO NOTHING;
 GET DIAGNOSTICS n=ROW_COUNT;
 RETURN jsonb_build_object('recorded',n=1,'duplicate',n=0);
END $$;

-- Updated command definitions.
CREATE OR REPLACE FUNCTION sf_private.reserve_cost(j uuid,n int) RETURNS boolean LANGUAGE plpgsql SET search_path='' AS $$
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
CREATE OR REPLACE FUNCTION sf_private.settle_cost(job_id uuid,attempt int,actual_micros bigint,metadata jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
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
CREATE OR REPLACE FUNCTION sf_private.finish_attempt(job_id uuid,token uuid,result jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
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
CREATE OR REPLACE FUNCTION sf_private.bootstrap_profile(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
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
CREATE OR REPLACE FUNCTION sf_private.claim_upload(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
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
CREATE OR REPLACE FUNCTION sf_private.validate_item(v jsonb) RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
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
CREATE OR REPLACE FUNCTION sf_private.create_manual_item(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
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
CREATE OR REPLACE FUNCTION sf_private.confirm_candidates(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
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
CREATE OR REPLACE FUNCTION sf_private.recent_proof(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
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
CREATE OR REPLACE FUNCTION sf_private.request_deletion(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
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
 r:=jsonb_build_object('id',deletion_id,'state','queued','access_revoked',true);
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
CREATE OR REPLACE FUNCTION sf_private.list_deletions() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
 SELECT coalesce(jsonb_agg(to_jsonb(d)),'[]') INTO result FROM (SELECT * FROM sf.deletion_jobs WHERE (state IN ('queued','retry_wait','running') OR (state='completed' AND backup_expiry_due_at>now())) AND next_attempt_at<=now() ORDER BY CASE WHEN state='completed' THEN 1 ELSE 0 END,next_attempt_at,requested_at LIMIT 20) d;
 RETURN result;
END $$;
CREATE OR REPLACE FUNCTION sf_private.purge_targets(deletion_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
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
CREATE OR REPLACE FUNCTION sf_private.store_normalized_pages(job_id uuid,token uuid,pages jsonb,content_sha text,selection_sha text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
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
GRANT CREATE ON SCHEMA sf_private TO sf_ops;
ALTER FUNCTION sf_private.required_ack(text,jsonb) OWNER TO sf_ops;
ALTER FUNCTION sf_private.analytics_server(text,uuid,jsonb) OWNER TO sf_ops;
ALTER FUNCTION sf_private.budget_signal(uuid) OWNER TO sf_ops;
REVOKE ALL ON FUNCTION sf_private.required_ack(text,jsonb),sf_private.analytics_server(text,uuid,jsonb),sf_private.budget_signal(uuid) FROM PUBLIC,anon,authenticated,sf_api,sf_worker;
REVOKE CREATE ON SCHEMA sf_private FROM sf_ops;
COMMIT;