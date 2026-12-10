import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import {projectRoot} from '../../packages/domain/config';

type J=Record<string,any>;
const root=projectRoot();
test('P0 PostgreSQL migrations and real least-privilege roles',async t=>{
  const database=`sf_test_${Date.now()}_${randomUUID().slice(0,8)}`;
  const admin=new pg.Client({connectionString:process.env.SF_ADMIN_DATABASE_URL});
  await admin.connect();
  assert.match(database,/^sf_test_[0-9]+_[0-9a-f]{8}$/);
  await admin.query(`CREATE DATABASE ${database}`);
  const url=(key:string)=>{const u=new URL(process.env[key]!);u.pathname='/'+database;return u.toString();};
  const owner=new pg.Client({connectionString:url('SF_ADMIN_DATABASE_URL')});
  const api=new pg.Pool({connectionString:url('SF_API_DATABASE_URL'),max:5});
  const worker=new pg.Client({connectionString:url('SF_WORKER_DATABASE_URL')});
  const auth=new pg.Client({connectionString:url('SF_AUTH_DATABASE_URL')});
  await owner.connect();
  let a:J,b:J,ha:J,hb:J;
  const invoke=async(name:string,p:J={},who:J=a)=>{
    const c=await api.connect();
    try{
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.actor_id',$1,true),set_config('app.session_id',$2,true),set_config('app.authenticated_at',$3,true)",[who.userId,who.sessionId,who.authenticatedAt]);
      assert.match(name,/^[a-z_]+$/);
      const result=(await c.query(`SELECT sf_private.${name}($1::jsonb) AS r`,[JSON.stringify(p)])).rows[0].r;
      await c.query('COMMIT');return result;
    }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
  };
  const read=async(sql:string,params:unknown[]=[],who:J=a)=>{
    const c=await api.connect();
    try{await c.query('BEGIN');await c.query("SELECT set_config('app.actor_id',$1,true),set_config('app.session_id',$2,true)",[who.userId,who.sessionId]);const r=await c.query(sql,params);await c.query('COMMIT');return r.rows;}
    catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
  };
  const wc=async(name:string,args:unknown[]=[])=>{
    assert.match(name,/^[a-z_]+$/);
    return (await worker.query(`SELECT sf_private.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) AS r`,args)).rows[0].r;
  };
  const refreshDoc=async(id:string)=>(await read('SELECT * FROM sf.documents WHERE id=$1',[id]))[0];
  const key=()=>randomUUID();
  const consent=()=>({purpose:'ai_processing',accepted:true,notice_version:'1.0',provider_config_version:'local-fixture-v1',expected_version:1,idempotency_key:key()});
  const item=(title='合成予定'):J=>({type:'event',scope:'household',date_mode:'date',title,start_date:'2027-04-15',end_date:'2027-04-16',timezone:'Asia/Tokyo',acknowledged_issues:[]});
  const upload=async(h=ha,who=a)=>{
    const fk=key();
    let d=await invoke('register_document',{household_id:h.id,client_document_key:key(),title:'合成資料',files:[{file_key:fk,expected_bytes:100,mime_type:'image/png'}],selected_pages:[{file_key:fk,source_page_number:1,rotation:0}],idempotency_key:key()},who);
    const lease=await invoke('claim_upload',{document_id:d.id,file_key:fk},who);
    d=await invoke('finalize_upload',{document_id:d.id,file_key:fk,lease_token:lease.lease_token,sha256:'a'.repeat(64),received_bytes:100},who);return d;
  };
  const start=async(d:J,who=a)=>invoke('request_extraction',{document_id:d.id,expected_version:d.version,request_key:key(),idempotency_key:key()},who);
  const cancel=async(documentId:string)=>{
    const d=await refreshDoc(documentId);
    const j=(await read('SELECT * FROM sf.extraction_jobs WHERE document_id=$1 AND generation=$2',[documentId,d.current_generation]))[0];
    return invoke('cancel_extraction',{document_id:documentId,job_id:j.id,expected_job_version:j.version,idempotency_key:key()});
  };
  const normalize=async(j:J)=>{
    const lease=await wc('claim_attempt',[j.id]);assert.ok(lease);
    await wc('store_normalized_pages',[j.id,lease.lease_token,JSON.stringify([{page_number:1,source_page_number:1,object_key:`pages/${j.document_id}/1.png`,media_type:'image/png',width_px:100,height_px:100,rotation:0,sha256:'a'.repeat(64)}]),'a'.repeat(64),'b'.repeat(64)]);
    return lease;
  };
  try{
    await t.test('fresh migrations apply against PostgreSQL, auth fixture separate',async()=>{
      await owner.query(await fs.readFile(path.join(root,'scripts/local-auth.sql'),'utf8'));
      for(const f of (await fs.readdir(path.join(root,'supabase/migrations'))).filter(x=>x.endsWith('.sql')).sort()) await owner.query(await fs.readFile(path.join(root,'supabase/migrations',f),'utf8'));
      await owner.query(await fs.readFile(path.join(root,'scripts/local-seed.sql'),'utf8'));
      await owner.query("INSERT INTO sf_private.runtime_settings(singleton,provider_config_version,price_config_version,estimate_per_page_micros,budget_micros) VALUES(true,'local-fixture-v1','local-price-v1',1000000,1000000000) ON CONFLICT(singleton) DO NOTHING");
      await worker.connect();await auth.connect();
      a=(await auth.query("SELECT auth.local_fixture_session('parent-a') r")).rows[0].r;
      b=(await auth.query("SELECT auth.local_fixture_session('parent-b') r")).rows[0].r;
      assert.equal((await owner.query("SHOW server_version")).rows.length,1);
    });
    await t.test('unadmitted and unverified subjects cannot bootstrap',async()=>{
      const uid=key(),sid=key();
      await owner.query('INSERT INTO auth.users(id,email,email_confirmed_at) VALUES($1,$2,now())',[uid,'unadmitted@example.invalid']);
      await owner.query('INSERT INTO auth.sessions(id,user_id) VALUES($1,$2)',[sid,uid]);
      await assert.rejects(invoke('bootstrap_profile',{display_name:'合成',terms_version:'1.0',privacy_version:'1.0'},{userId:uid,sessionId:sid,authenticatedAt:new Date().toISOString()}),/SF_PILOT_NOT_ADMITTED/);
      await owner.query('UPDATE auth.users SET email_confirmed_at=NULL WHERE id=$1',[uid]);
      await assert.rejects(invoke('bootstrap_profile',{display_name:'合成',terms_version:'1.0',privacy_version:'1.0'},{userId:uid,sessionId:sid,authenticatedAt:new Date().toISOString()}),/SF_AUTH_REQUIRED/);
    });
    await t.test('atomic household owner, pilot claim, and bounded consent',async()=>{
      for(const who of [a,b])await invoke('bootstrap_profile',{display_name:'合成保護者',terms_version:'1.0',privacy_version:'1.0'},who);
      ha=await invoke('create_household',{name:'合成家庭A',idempotency_key:key()});
      hb=await invoke('create_household',{name:'合成家庭B',idempotency_key:key()},b);
      await invoke('update_consent',consent());await invoke('update_consent',consent(),b);
      const periods=await read('SELECT * FROM sf.usage_periods');
      assert.equal(periods.length,1);assert.equal(periods[0].allowance_documents,50);assert.equal(periods[0].allowance_pages,150);
      assert.equal(new Date(periods[0].ends_at).valueOf()-new Date(periods[0].starts_at).valueOf(),14*86400000);
      await assert.rejects(owner.query("INSERT INTO sf.households(name,owner_user_id) VALUES('ownerなし',$1)",[a.userId]),/foreign key|invalid household/);
    });
    await t.test('actual API and worker roles deny arbitrary DML, auth reads and capability escalation',async()=>{
      await assert.rejects(api.query("UPDATE sf.households SET name='forbidden'"),/permission denied/);
      await assert.rejects(worker.query('SELECT * FROM sf.documents'),/permission denied/);
      await assert.rejects(api.query('SELECT * FROM auth.sessions'),/permission denied/);
      await assert.rejects(api.query('SET ROLE sf_ops'),/permission denied/);
      await assert.rejects(worker.query("SELECT sf_private.create_household('{}')"),/permission denied/);
      assert.equal((await read('SELECT * FROM sf.households WHERE id=$1',[hb.id])).length,0);
      await assert.rejects(invoke('create_manual_item',{household_id:hb.id,client_item_key:key(),payload:item(),idempotency_key:key()}),/SF_NOT_FOUND/);
    });
    let firstDoc:J,firstJob:J,firstCandidate:J,thirdCandidate:J,confirmed:J;
    await t.test('interrupted upload acquires a distinct private object and rejects the old lease',async()=>{
      const fileKey=key();
      const d=await invoke('register_document',{household_id:ha.id,client_document_key:key(),title:'中断する合成資料',files:[{file_key:fileKey,expected_bytes:100,mime_type:'image/png'}],selected_pages:[{file_key:fileKey,source_page_number:1,rotation:0}],idempotency_key:key()});
      const before=await invoke('claim_upload',{document_id:d.id,file_key:fileKey});
      await owner.query("UPDATE sf.documents SET upload_manifest=jsonb_set(upload_manifest,'{0,lease_until}',to_jsonb(now()-interval '1 second')) WHERE id=$1",[d.id]);
      const after=await invoke('claim_upload',{document_id:d.id,file_key:fileKey});
      assert.notEqual(before.file.object_key,after.file.object_key);
      await assert.rejects(invoke('finalize_upload',{document_id:d.id,file_key:fileKey,lease_token:before.lease_token,sha256:'a'.repeat(64),received_bytes:100}),/SF_STALE_LEASE/);
      const ready=await invoke('finalize_upload',{document_id:d.id,file_key:fileKey,lease_token:after.lease_token,sha256:'a'.repeat(64),received_bytes:100});
      await invoke('request_deletion',{scope:'original',target_id:d.id,expected_version:ready.version,idempotency_key:key()});
    });
    await t.test('auth upload lease, cross-household original isolation, duplicate task and fenced candidate save',async()=>{
      firstDoc=await upload();firstJob=await start(firstDoc);
      const lease=await normalize(firstJob);
      assert.equal(await wc('claim_attempt',[firstJob.id]),null);
      assert.equal((await read('SELECT * FROM sf.document_pages WHERE document_id=$1',[firstDoc.id],b)).length,0);
      assert.equal((await read('SELECT * FROM sf.action_items')).length,0);
      await wc('start_external_attempt',[firstJob.id,lease.lease_token]);
      await wc('settle_cost',[firstJob.id,1,0,JSON.stringify({ocr_pages:1})]);
      await wc('finish_attempt',[firstJob.id,lease.lease_token,JSON.stringify({result_kind:'candidates',candidates:Array.from({length:4},(_,index)=>({...item(`合成遠足候補${index+1}`),evidence:[{page_number:1,field:'title',excerpt:'4月15日 合成遠足'}],inference_flags:['year_inferred','invalid_date'],issues:[{code:'INVALID_DATE',field:'start_date'}],raw_model:{start_date:'2027-02-30'}})),pages:[]})]);
      const candidates=await read('SELECT * FROM sf.extraction_candidates WHERE document_id=$1 ORDER BY candidate_index',[firstDoc.id]);
      firstCandidate=candidates[0];thirdCandidate=candidates[2];assert.equal(candidates.length,4);
      assert.equal((await read('SELECT * FROM sf.extraction_candidates WHERE document_id=$1',[firstDoc.id],b)).length,0);
      assert.equal((await read('SELECT * FROM sf.action_items')).length,0);
      await assert.rejects(wc('finish_attempt',[firstJob.id,lease.lease_token,JSON.stringify({result_kind:'no_candidates',candidates:[]})]),/SF_STALE_LEASE/);
    });
    await t.test('selected edited candidates only, atomic confirmation and stable business/idempotency key',async()=>{
      firstDoc=await refreshDoc(firstDoc.id);
      const p={document_id:firstDoc.id,expected_version:firstDoc.version,share_original_accepted:true,idempotency_key:key(),selections:[firstCandidate,thirdCandidate].map((candidate,index)=>({candidate_id:candidate.id,expected_version:candidate.version,client_item_key:key(),operation:'create',payload:{...item(index===0?'本人が訂正した合成遠足':'選択した第三候補の訂正値'),start_date:'2027-04-17',end_date:'2027-04-18',acknowledged_issues:['inferred_date']}}))};
      await assert.rejects(invoke('confirm_candidates',{...p,selections:p.selections.map(s=>({...s,payload:{...s.payload,start_date:'2027-04-15',end_date:'2027-04-16'}}))}),/SF_DATE_CORRECTION_REQUIRED/);
      await assert.rejects(invoke('confirm_candidates',{...p,selections:p.selections.map(s=>({...s,payload:{...s.payload,acknowledged_issues:[]}}))}),/SF_REVIEW_REQUIRED/);
      const results=await Promise.all([invoke('confirm_candidates',p),invoke('confirm_candidates',p)]);
      assert.deepEqual(results[0],results[1]);
      confirmed=(await read('SELECT * FROM sf.action_items WHERE id=$1',[results[0].item_ids[0]]))[0];
      assert.equal(confirmed.title,'本人が訂正した合成遠足');assert.equal((await read('SELECT * FROM sf.action_items')).length,2);
      assert.equal((await read("SELECT * FROM sf.extraction_candidates WHERE document_id=$1 AND confirmed_variants='[]'",[firstDoc.id])).length,2);
      await assert.rejects(owner.query("UPDATE sf.extraction_candidates SET confirmed_variants='[]' WHERE id=$1",[firstCandidate.id]),/append-only/);
      await assert.rejects(owner.query("UPDATE sf.extraction_candidates SET payload=payload||'{\"title\":\"immutable\"}'::jsonb WHERE id=$1",[firstCandidate.id]),/immutable business identity/);
      await assert.rejects(owner.query('UPDATE sf.documents SET household_id=$1 WHERE id=$2',[hb.id,firstDoc.id]),/household_id is immutable/);
      await assert.rejects(owner.query("INSERT INTO sf.item_evidence(household_id,item_id,field_name,excerpt) VALUES($1,$2,'title','cross household')",[hb.id,confirmed.id]),/foreign key/);
      await assert.rejects(invoke('confirm_candidates',{...p,selections:[]}),/SF_IDEMPOTENCY_CONFLICT/);
      await assert.rejects(invoke('update_item',{item_id:confirmed.id,expected_version:0,idempotency_key:key(),payload:item()}),/SF_VERSION_CONFLICT/);
      await assert.rejects(invoke('prepare_calendar_export',{item_id:confirmed.id,expected_version:confirmed.version,idempotency_key:key()},b),/SF_NOT_FOUND/);
    });
    await t.test('original deletion revokes read instantly, destroys candidates but retains confirmed item',async()=>{
      firstDoc=await refreshDoc(firstDoc.id);
      const del=await invoke('request_deletion',{scope:'original',target_id:firstDoc.id,expected_version:firstDoc.version,idempotency_key:key()});
      assert.equal((await read('SELECT * FROM sf.document_pages WHERE document_id=$1',[firstDoc.id])).length,0);
      await wc('purge_targets',[del.id]);
      assert.equal((await read('SELECT * FROM sf.extraction_candidates WHERE document_id=$1',[firstDoc.id])).length,0);
      const remaining=(await read('SELECT * FROM sf.action_items WHERE id=$1',[confirmed.id]))[0];
      assert.equal(remaining.title,confirmed.title);assert.equal(remaining.source_document_id,null);assert.equal(remaining.source_state,'deleted');
      assert.equal((await owner.query('SELECT * FROM sf.document_pages WHERE document_id=$1',[firstDoc.id])).rowCount,0);
    });
    await t.test('concurrent upload quota reservation accepts at most two, independently of extraction quota',async()=>{
      const attempts=await Promise.allSettled([upload(),upload(),upload()]);
      assert.equal(attempts.filter(x=>x.status==='fulfilled').length,2);
      assert.match(String((attempts.find(x=>x.status==='rejected') as PromiseRejectedResult).reason),/SF_LIMIT_UPLOADS/);
      for(const attempt of attempts)if(attempt.status==='fulfilled'){
        const d=attempt.value;await invoke('request_deletion',{scope:'original',target_id:d.id,expected_version:d.version,idempotency_key:key()});
      }
    });
    await t.test('cancellation and consent withdrawal fence late responses and preserve incurred costs',async()=>{
      const d=await upload();const j=await start(d);const lease=await normalize(j);await wc('start_external_attempt',[j.id,lease.lease_token]);
      const c=(await read("SELECT * FROM sf.consents WHERE purpose='ai_processing'"))[0];
      await invoke('update_consent',{...consent(),accepted:false,expected_version:c.version});
      await assert.rejects(wc('validate_attempt',[j.id,lease.lease_token]),/SF_STALE_LEASE/);
      await assert.rejects(wc('finish_attempt',[j.id,lease.lease_token,JSON.stringify({result_kind:'no_candidates',candidates:[]})]),/SF_STALE_LEASE/);
      await wc('settle_cost',[j.id,1,null,JSON.stringify({})]);
      assert.equal((await owner.query('SELECT state FROM sf.cost_reservations WHERE job_id=$1',[j.id])).rows[0].state,'unknown');
      assert.equal((await owner.query('SELECT state FROM sf.usage_reservations WHERE job_id=$1',[j.id])).rows[0].state,'released');
      const current=(await read("SELECT * FROM sf.consents WHERE purpose='ai_processing'"))[0];await invoke('update_consent',{...consent(),expected_version:current.version});
    });
    await t.test('expired lease recovered; stale worker cannot validate or commit',async()=>{
      const d=await upload();const j=await start(d);const lease=await normalize(j);await wc('start_external_attempt',[j.id,lease.lease_token]);
      await owner.query("UPDATE sf.extraction_jobs SET lease_until=now()-interval '1 second',attempt_deadline_at=now()-interval '31 seconds' WHERE id=$1",[j.id]);
      const result=await wc('maintenance');assert.ok(result.leases_recovered>=1);
      await assert.rejects(wc('validate_attempt',[j.id,lease.lease_token]),/SF_STALE_LEASE/);
      await cancel(d.id);
    });
    await t.test('budget stop preserves reading, manual entry and deletion',async()=>{
      await owner.query('UPDATE sf.service_budgets SET budget_micros=reserved_micros+spent_micros+1000000');
      const warningDoc=await upload();const warningJob=await start(warningDoc);const warningLease=await normalize(warningJob);
      assert.equal((await owner.query("SELECT count(*)::int n FROM sf.outbox_events WHERE topic='budget_warning'")).rows[0].n,1);
      await wc('validate_external_send',[warningJob.id,warningLease.lease_token]);await wc('start_external_attempt',[warningJob.id,warningLease.lease_token]);
      await owner.query('UPDATE sf.service_budgets SET ai_enabled=false');
      await assert.rejects(wc('validate_external_send',[warningJob.id,warningLease.lease_token]),/SF_BUDGET_STOP/);
      await wc('settle_cost',[warningJob.id,1,0,'{}']);
      assert.equal((await wc('finish_attempt',[warningJob.id,warningLease.lease_token,JSON.stringify({result_kind:'no_candidates',candidates:[]})])).state,'succeeded');
      await invoke('request_deletion',{scope:'original',target_id:warningDoc.id,expected_version:(await refreshDoc(warningDoc.id)).version,idempotency_key:key()});
      await owner.query('UPDATE sf.service_budgets SET budget_micros=1000000000');
      await owner.query('UPDATE sf.service_budgets SET ai_enabled=false');
      const d=await upload();await assert.rejects(start(d),/SF_BUDGET_STOP/);
      const manual=await invoke('create_manual_item',{household_id:ha.id,client_item_key:key(),payload:item('予算停止後の手入力'),idempotency_key:key()});
      assert.ok((await read('SELECT * FROM sf.action_items WHERE id=$1',[manual.id])).length);
      await invoke('request_deletion',{scope:'item',target_id:manual.id,expected_version:manual.version,idempotency_key:key()});
      await owner.query('UPDATE sf.service_budgets SET ai_enabled=true');
    });
    await t.test('date validation and unknown explicit review; metrics restricted to consent/allowlist',async()=>{
      await assert.rejects(invoke('create_manual_item',{household_id:ha.id,client_item_key:key(),payload:itemWithDate('2027-02-30'),idempotency_key:key()}),/date\/time field|date\/time|out of range/);
      await assert.rejects(invoke('create_manual_item',{household_id:ha.id,client_item_key:key(),payload:{...item(),date_mode:'unknown',start_date:null,end_date:null},idempotency_key:key()}),/SF_REVIEW_REQUIRED/);
      assert.equal((await invoke('record_analytics',{event:'review_opened'})).recorded,false);
      await invoke('update_consent',{purpose:'optional_analytics',accepted:true,notice_version:'1.0',expected_version:1,idempotency_key:key()});
      await assert.rejects(invoke('record_analytics',{event:'review_opened',original:'個人本文'}),/SF_INVALID_INPUT/);
      assert.equal((await invoke('record_analytics',{event:'review_opened'})).recorded,true);
      const event={event:'field_corrected',event_id:key(),properties:{field_type:'date',duration_ms:100}};
      assert.equal((await invoke('record_analytics',event)).recorded,true);
      assert.equal((await invoke('record_analytics',event)).duplicate,true);
      await assert.rejects(invoke('record_analytics',{event:'review_opened',properties:{error_code:'school-name'}}),/SF_INVALID_INPUT/);
      assert.equal((await invoke('record_analytics',{event:'item_confirmed',event_id:key(),properties:{candidate_count:50}})).server_derived,true);
      function itemWithDate(date:string){return {...item(),start_date:date,end_date:date};}
    });
    await t.test('page selection, candidate editing/discard, export snapshot and unknown save result',async()=>{
      // Clear a ready upload intentionally left by the budget-stop test.
      for(const d of await read("SELECT * FROM sf.documents WHERE state IN ('uploading','ready')"))await invoke('request_deletion',{scope:'original',target_id:d.id,expected_version:d.version,idempotency_key:key()});
      let d=await upload();
      d=await invoke('set_page_selections',{document_id:d.id,expected_version:d.version,selected_pages:d.selected_pages,idempotency_key:key()});
      const j=await start(d);const lease=await normalize(j);await wc('start_external_attempt',[j.id,lease.lease_token]);
      await wc('settle_cost',[j.id,1,0,'{}']);await wc('finish_attempt',[j.id,lease.lease_token,JSON.stringify({result_kind:'no_candidates',candidates:[]})]);
      let c=await invoke('create_manual_candidate',{document_id:d.id,client_candidate_key:key(),payload:item('手動候補'),evidence:[],idempotency_key:key()});
      c=await invoke('update_candidate',{candidate_id:c.id,expected_version:c.version,value:item('訂正済み手動候補'),draft_variants:[],idempotency_key:key()});
      assert.equal(c.edited_payload.title,'訂正済み手動候補');
      c=await invoke('discard_candidate',{candidate_id:c.id,expected_version:c.version,idempotency_key:key()});
      assert.equal(c.review_state,'discarded');
      const freeRetry=await start(await refreshDoc(d.id));
      const freeReservation=(await owner.query('SELECT document_units,page_units FROM sf.usage_reservations WHERE job_id=$1',[freeRetry.id])).rows[0];
      assert.deepEqual(freeReservation,{document_units:0,page_units:0});
      const retryLease=await normalize(freeRetry);await wc('start_external_attempt',[freeRetry.id,retryLease.lease_token]);
      await wc('settle_cost',[freeRetry.id,1,0,'{}']);await wc('finish_attempt',[freeRetry.id,retryLease.lease_token,JSON.stringify({result_kind:'no_candidates',candidates:[]})]);
      const usedFree=await refreshDoc(d.id);assert.equal(usedFree.manual_reanalysis_count,1);
      await assert.rejects(start(usedFree),/SF_ADDITIONAL_USAGE_ACK_REQUIRED/);
      const charged=await invoke('request_extraction',{document_id:d.id,expected_version:usedFree.version,request_key:key(),idempotency_key:key(),additional_usage_accepted:true});
      assert.equal((await owner.query('SELECT document_units FROM sf.usage_reservations WHERE job_id=$1',[charged.id])).rows[0].document_units,1);
      await cancel(d.id);
      const manual=await invoke('create_manual_item',{household_id:ha.id,client_item_key:key(),payload:{...item(),date_mode:'datetime',start_date:null,end_date:null,start_at:'2027-04-15T09:00:00+09:00',end_at:null},idempotency_key:key()});
      await assert.rejects(invoke('prepare_calendar_export',{item_id:manual.id,expected_version:manual.version,options:{presentation:'original'},idempotency_key:key()}),/SF_CALENDAR_DATE_REQUIRED/);
      const exp=await invoke('prepare_calendar_export',{item_id:manual.id,expected_version:manual.version,options:{presentation:'all_day',title:'出力用タイトル',notes:'合成'},idempotency_key:key()});
      assert.equal(exp.snapshot.start_date,'2027-04-15');assert.equal(exp.snapshot.end_date_exclusive,'2027-04-16');assert.equal(exp.state,'prepared');
      assert.equal((await read('SELECT * FROM sf.action_items WHERE id=$1',[manual.id]))[0].title,manual.title);
      await assert.rejects(invoke('record_calendar_result',{export_id:exp.id,expected_version:exp.version,result:'saved',idempotency_key:key()}),/SF_CALENDAR_SAVE_UNVERIFIED/);
      assert.equal((await invoke('record_calendar_result',{export_id:exp.id,expected_version:exp.version,result:'handed_off',idempotency_key:key()})).state,'handed_off');
    });
    await t.test('job concurrency and period reservation remain bounded under racing requests',async()=>{
      const d1=await upload();const j1=await start(d1);const d2=await upload();const j2=await start(d2);const d3=await upload();
      await assert.rejects(start(d3),/SF_LIMIT_JOBS/);
      for(const d of [d1,d2])await cancel(d.id);
      const d4=await upload();
      await owner.query('UPDATE sf.usage_periods SET allowance_documents=consumed_documents+1 WHERE household_id=$1',[ha.id]);
      const attempts=await Promise.allSettled([start(d3),start(d4)]);
      assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1);
      assert.match(String((attempts.find(x=>x.status==='rejected') as PromiseRejectedResult).reason),/SF_LIMIT_ALLOWANCE/);
      await owner.query('UPDATE sf.usage_periods SET allowance_documents=50 WHERE household_id=$1',[ha.id]);
      for(const d of [d3,d4]){const current=await refreshDoc(d.id);await invoke('request_deletion',{scope:'original',target_id:d.id,expected_version:current.version,idempotency_key:key()});}
      assert.notEqual(j1.id,j2.id);
    });
    await t.test('daily attempts are separate; maximum three external attempts; zero candidates consume allowance',async()=>{
      const d=await upload();const j=await start(d);let lease=await normalize(j);
      await owner.query("UPDATE sf.daily_attempt_counters SET started_attempts=attempt_limit WHERE household_id=$1 AND local_date=(now() AT TIME ZONE 'Asia/Tokyo')::date",[ha.id]);
      await assert.rejects(wc('start_external_attempt',[j.id,lease.lease_token]),/SF_LIMIT_DAILY/);
      await owner.query("UPDATE sf.daily_attempt_counters SET started_attempts=0 WHERE household_id=$1 AND local_date=(now() AT TIME ZONE 'Asia/Tokyo')::date",[ha.id]);
      for(let n=1;n<=3;n++){
        const started=await wc('start_external_attempt',[j.id,lease.lease_token]);assert.equal(started.attempt_count,n);
        await wc('settle_cost',[j.id,n,0,'{}']);const failed=await wc('fail_attempt',[j.id,lease.lease_token,'NETWORK_FAILURE',true]);
        assert.equal(failed.state,n<3?'retry_wait':'failed');
        if(n<3){await owner.query("UPDATE sf.extraction_jobs SET next_attempt_at=now()-interval '1 second' WHERE id=$1",[j.id]);lease=await wc('claim_attempt',[j.id]);}
      }
      assert.equal(await wc('claim_attempt',[j.id]),null);
      assert.equal((await owner.query('SELECT state FROM sf.usage_reservations WHERE job_id=$1',[j.id])).rows[0].state,'released');
      assert.equal((await owner.query("SELECT started_attempts FROM sf.daily_attempt_counters WHERE household_id=$1 AND local_date=(now() AT TIME ZONE 'Asia/Tokyo')::date",[ha.id])).rows[0].started_attempts,3);
      const zero=(await owner.query("SELECT count(*)::int n FROM sf.usage_reservations r JOIN sf.extraction_jobs j ON j.id=r.job_id WHERE j.result_kind='no_candidates' AND r.state='consumed'")).rows[0].n;assert.ok(zero>=1);
    });
    await t.test('job-specific cancel and retry reject old generations and stale versions; exact replay is inert',async()=>{
      const d=await upload();const j1=await start(d);
      const firstCancel={document_id:d.id,job_id:j1.id,expected_job_version:j1.version,idempotency_key:key()};
      await invoke('cancel_extraction',firstCancel);
      const cancelled=(await read('SELECT * FROM sf.extraction_jobs WHERE id=$1',[j1.id]))[0];assert.equal(cancelled.state,'cancelled');
      const retry={document_id:d.id,job_id:j1.id,expected_job_version:cancelled.version,request_key:key(),idempotency_key:key()};
      const j2=await invoke('request_extraction',retry);assert.equal(j2.generation,j1.generation+1);
      assert.equal((await invoke('request_extraction',retry)).id,j2.id);
      await invoke('cancel_extraction',firstCancel); // Replay must not cancel j2.
      assert.equal((await read('SELECT state FROM sf.extraction_jobs WHERE id=$1',[j2.id]))[0].state,'queued');
      await assert.rejects(invoke('cancel_extraction',{...firstCancel,expected_job_version:cancelled.version,idempotency_key:key()}),/SF_VERSION_CONFLICT/);
      await assert.rejects(invoke('request_extraction',{...retry,request_key:key(),idempotency_key:key()}),/SF_VERSION_CONFLICT/);
      const other=await upload();
      await assert.rejects(invoke('cancel_extraction',{document_id:other.id,job_id:j2.id,expected_job_version:j2.version,idempotency_key:key()}),/SF_NOT_FOUND/);
      await invoke('request_deletion',{scope:'original',target_id:other.id,expected_version:other.version,idempotency_key:key()});
      await owner.query("UPDATE sf.extraction_jobs SET stage='ocr' WHERE id=$1",[j2.id]);
      await assert.rejects(invoke('cancel_extraction',{document_id:d.id,job_id:j2.id,expected_job_version:j2.version,idempotency_key:key()}),/SF_VERSION_CONFLICT/);
      const current=(await read('SELECT * FROM sf.extraction_jobs WHERE id=$1',[j2.id]))[0];
      await assert.rejects(invoke('request_extraction',{document_id:d.id,job_id:j2.id,expected_job_version:current.version,request_key:key(),idempotency_key:key()}),/SF_INVALID_STATE/);
      await cancel(d.id);
      const terminal=(await read('SELECT * FROM sf.extraction_jobs WHERE id=$1',[j2.id]))[0];
      await invoke('cancel_extraction',{document_id:d.id,job_id:j2.id,expected_job_version:terminal.version,idempotency_key:key()});
      assert.equal((await read('SELECT version FROM sf.extraction_jobs WHERE id=$1',[j2.id]))[0].version,terminal.version);
      assert.equal((await owner.query('SELECT count(*)::int n FROM sf.extraction_jobs WHERE document_id=$1',[d.id])).rows[0].n,2);
      assert.equal((await owner.query("SELECT count(*)::int n FROM sf.outbox_events WHERE topic='extraction' AND aggregate_id=ANY($1::uuid[])",[[j1.id,j2.id]])).rows[0].n,2);
    });
    await t.test('retention deadlines enqueue physical erasure and completed tombstones are reswept',async()=>{
      const incomplete=await upload();
      assert.ok(Math.abs(Date.parse(incomplete.upload_expires_at)-Date.parse(incomplete.created_at)-86400000)<1000);
      assert.ok(Math.abs(Date.parse(incomplete.draft_expires_at)-Date.parse(incomplete.created_at)-7*86400000)<1000);
      await owner.query("UPDATE sf.documents SET upload_expires_at=now()-interval '1 second' WHERE id=$1",[incomplete.id]);
      await wc('maintenance');
      assert.equal((await read('SELECT id FROM sf.documents WHERE id=$1',[incomplete.id])).length,0);
      const privateDraft=await upload();
      await owner.query("UPDATE sf.documents SET state='review_required',draft_expires_at=now()-interval '1 second' WHERE id=$1",[privateDraft.id]);
      const shared=await upload();
      await owner.query("UPDATE sf.documents SET state='confirmed',visibility='household',first_confirmed_at=now()-interval '30 days',original_expires_at=now()-interval '1 second' WHERE id=$1",[shared.id]);
      const retained=await invoke('create_manual_item',{household_id:ha.id,client_item_key:key(),payload:item('保持期限確認'),idempotency_key:key()});
      assert.equal((await owner.query("SELECT retention_until=(greatest(confirmed_at AT TIME ZONE 'Asia/Tokyo',end_date::timestamp)+interval '24 months') AT TIME ZONE 'Asia/Tokyo' AS exact FROM sf.action_items WHERE id=$1",[retained.id])).rows[0].exact,true);
      await owner.query("UPDATE sf.action_items SET retention_until=now()-interval '1 second' WHERE id=$1",[retained.id]);
      const result=await wc('maintenance');assert.ok(result.retention_enqueued>=3);
      for(const id of [privateDraft.id,shared.id])assert.equal((await read('SELECT id FROM sf.documents WHERE id=$1',[id])).length,0);
      assert.equal((await read('SELECT id FROM sf.action_items WHERE id=$1',[retained.id])).length,0);
      const deletions=(await owner.query('SELECT * FROM sf.deletion_jobs WHERE target_id=ANY($1::uuid[])',[[incomplete.id,privateDraft.id,shared.id,retained.id]])).rows;
      assert.equal(deletions.length,4);
      for(const deletion of deletions){
        assert.ok(Math.abs(deletion.active_purge_due_at.getTime()-deletion.requested_at.getTime()-86400000)<1000);
        assert.ok(Math.abs(deletion.backup_expiry_due_at.getTime()-deletion.requested_at.getTime()-35*86400000)<1000);
        const purged=await wc('purge_targets',[deletion.id]);assert.equal(purged.state,'completed');
      }
      assert.equal((await owner.query('SELECT title,upload_manifest FROM sf.documents WHERE id=$1',[shared.id])).rows[0].title,'削除済み資料');
      const completed=deletions.find(d=>d.target_id===shared.id)!;
      await owner.query("UPDATE sf.deletion_jobs SET next_attempt_at=now()-interval '1 day' WHERE id=$1",[completed.id]);
      const sweep=await wc('list_deletions');assert.ok(sweep.some((d:J)=>d.id===completed.id&&d.state==='completed'&&d.targets.document_ids.includes(shared.id)));
      await wc('purge_targets',[completed.id]);
      assert.equal((await owner.query('SELECT next_attempt_at>now() AS deferred FROM sf.deletion_jobs WHERE id=$1',[completed.id])).rows[0].deferred,true);
      await wc('maintenance');
      assert.equal((await owner.query('SELECT count(*)::int n FROM sf.deletion_jobs WHERE target_id=ANY($1::uuid[])',[[incomplete.id,privateDraft.id,shared.id,retained.id]])).rows[0].n,4);
    });
    await t.test('account deletion requires recent proof and pilot cannot be reclaimed; logged-out JWT rejected',async()=>{
      const profile=(await read('SELECT * FROM sf.profiles WHERE id=$1',[b.userId],b))[0];
      await assert.rejects(invoke('request_deletion',{scope:'account',target_id:b.userId,expected_version:profile.version,idempotency_key:key()},b),/SF_RECENT_AUTH_REQUIRED/);
      const proof=await invoke('recent_proof',{purpose:'delete_account',target_id:b.userId},b);
      await assert.rejects(invoke('request_deletion',{scope:'account',target_id:b.userId,expected_version:profile.version,recent_proof:proof.id,idempotency_key:key()},b),/SF_OWNERSHIP_TRANSFER_REQUIRED/);
      const householdProof=await invoke('recent_proof',{purpose:'delete_household',target_id:hb.id},b);
      const hdel=await invoke('request_deletion',{scope:'household',target_id:hb.id,expected_version:hb.version,recent_proof:householdProof.id,idempotency_key:key()},b);
      await wc('purge_targets',[hdel.id]);
      await assert.rejects(invoke('create_household',{name:'再取得防止',idempotency_key:key()},b),/SF_PILOT_ALREADY_CLAIMED/);
      const del=await invoke('request_deletion',{scope:'account',target_id:b.userId,expected_version:profile.version,recent_proof:proof.id,idempotency_key:key()},b);
      await wc('purge_targets',[del.id]);
      assert.ok((await owner.query('SELECT claimed_at FROM sf_private.pilot_admissions WHERE auth_user_id=$1',[b.userId])).rows[0].claimed_at);
      await assert.rejects(invoke('bootstrap_profile',{display_name:'再取得',terms_version:'1.0',privacy_version:'1.0'},b),/SF_AUTH_REQUIRED/);
      await invoke('logout_session',{});
      assert.equal((await read('SELECT * FROM sf.action_items')).length,0);
      await assert.rejects(invoke('create_manual_item',{household_id:ha.id,client_item_key:key(),payload:item(),idempotency_key:key()}),/SF_AUTH_REQUIRED/);
    });
  }finally{
    await Promise.allSettled([api.end(),worker.end(),auth.end(),owner.end()]);
    await admin.query(`DROP DATABASE ${database} WITH (FORCE)`);await admin.end();
  }
});
