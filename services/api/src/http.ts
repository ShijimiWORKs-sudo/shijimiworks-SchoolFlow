import {randomUUID,createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {config} from '../../../packages/domain/config';
import {AppError,asAppError,messages} from '../../../packages/domain/errors';
import {validateRequest} from '../../../packages/domain/contracts';
import {suggestedAction,validateAction} from '../../../packages/domain/actions';
import {calendarPreview,createIcs} from '../../../packages/domain/calendar';
import {authenticate,checkCsrf,csrf,localLogin,sessionCookie,clearSessionCookie,requestOtp,verifyOtp,refreshSession,throttle,providerLogout,signedToken,readToken} from './auth';
import {transaction,command,type Actor} from './db';
import {storageFromEnv} from './storage';
type Row=Record<string,any>;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const keys=(row:Row,names:string[])=>Object.fromEntries(names.map(key=>[key,row[key]??null]));
const version=(r:Row)=>({...r,version:Number(r.version)});
const identity=(actor:Actor)=>({userId:actor.userId,sessionId:actor.sessionId});
const deletionDto=(r:Row)=>({id:r.id,target_type:({original:'document_original',document_and_items:'document_with_items',item:'item',household:'household',account:'account'} as Row)[r.scope],target_id:r.target_id,status:r.state,access_revoked_at:r.requested_at,active_delete_deadline:r.active_purge_due_at,backup_delete_deadline:r.backup_expiry_due_at,finished_at:r.completed_at??null});
function matchVersion(request:Request){const v=request.headers.get('if-match');if(!v)throw new AppError('VERSION_REQUIRED',428);if(!/^"(?:0|[1-9]\d*)"$/.test(v))throw new AppError('INVALID_INPUT');return Number(v.slice(1,-1));}
function idempotency(request:Request){const id=request.headers.get('idempotency-key');if(!id||!uuid.test(id))throw new AppError('INVALID_INPUT');return id;}
async function json(request:Request){
  if(!(request.headers.get('content-type')??'').includes('application/json'))throw new AppError('INVALID_INPUT',415);
  const reader=request.body?.getReader();if(!reader)throw new AppError('INVALID_INPUT',400);const chunks:Uint8Array[]=[];let size=0;
  for(;;){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>1_000_000){await reader.cancel();throw new AppError('PAYLOAD_TOO_LARGE',413);}chunks.push(part.value);}
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw new AppError('INVALID_INPUT',400);}
}
async function checkedBody(request:Request,op:string){const data=await json(request);validateRequest(op,data);return data;}
const tables=new Set(['profiles','households','documents','extraction_jobs','extraction_candidates','action_items','calendar_exports','deletion_jobs']);
async function one(actor:Actor,table:string,id:string){
  if(!uuid.test(id)||!tables.has(table))throw new AppError('NOT_FOUND',404);
  return transaction(actor,async c=>{const row=(await c.query(`SELECT * FROM sf.${table} WHERE id=$1`,[id])).rows[0];if(!row)throw new AppError('NOT_FOUND',404);return row;});
}
async function household(actor:Actor){return transaction(actor,async c=>{const row=(await c.query("SELECT h.* FROM sf.households h JOIN sf.household_memberships m ON m.household_id=h.id WHERE m.user_id=$1 AND m.state='active'",[actor.userId])).rows[0];if(!row)throw new AppError('NOT_FOUND',404);return row;});}
async function profile(actor:Actor){const p=await one(actor,'profiles',actor.userId);let h:Row|null=null;try{h=await household(actor);}catch(error){if(!(error instanceof AppError)||error.status!==404)throw error;}return {...keys(p,['id','display_name','created_at']),version:Number(p.version),household_id:h?.id??null,membership_role:h?'owner':null,locale:'ja-JP'};}
function pageDto(row:Row){return keys(row,['page_number','source_page_number','width_px','height_px','rotation','media_type']);}
async function documentDto(actor:Actor,row:Row){return transaction(actor,async c=>{
  const pages=(await c.query('SELECT * FROM sf.document_pages WHERE document_id=$1 ORDER BY page_number',[row.id])).rows.map(pageDto);
  const job=(await c.query('SELECT id FROM sf.extraction_jobs WHERE document_id=$1 ORDER BY generation DESC LIMIT 1',[row.id])).rows[0];
  return {...keys(row,['id','household_id','created_by','title','issuer','issue_date','state','visibility','original_state','source_page_count','current_generation','manual_reanalysis_count','first_confirmed_at','original_expires_at','created_at','updated_at']),version:Number(row.version),selected_page_count:row.selected_page_count??0,pages,current_job_id:job?.id??null};
});}
function jobDto(row:Row){return {...keys(row,['id','document_id','generation','attempt_count','stage','result_kind','error_code','attempt_deadline_at','created_at','updated_at','finished_at']),version:Number(row.version),status:row.state,effective_status:row.state==='running'&&Date.parse(row.attempt_deadline_at)<Date.now()?'timeout_waiting':row.state,retryable:row.state==='failed',next_retry_at:row.state==='retry_wait'?row.next_attempt_at:null};}
function itemDto(row:Row):Row{const value={...suggestedAction(row),scope:row.scope,status:row.status,amount_jpy:row.amount_jpy==null?null:Number(row.amount_jpy),due_time:row.due_time?.slice(0,5)??null,acknowledgements:Object.fromEntries((row.acknowledged_issues??[]).map((k:string)=>[k,true]))};return {...keys(row,['id','household_id','source_document_id','confirmed_at','created_at','updated_at','retention_until']),version:Number(row.version),value,evidence:row.evidence??[],original_state:row.source_state};}
async function withItemEvidence(actor:Actor,rows:Row[]){if(!rows.length)return rows;const evidence=await transaction(actor,async c=>(await c.query('SELECT item_id,field_name AS field,page_number,source_page_number,excerpt,NOT inferred AS verified FROM sf.item_evidence WHERE item_id=ANY($1::uuid[])',[rows.map(r=>r.id)])).rows);return rows.map(row=>({...row,evidence:evidence.filter(v=>v.item_id===row.id).map(({item_id:_id,...v})=>v)}));}
function candidateDto(row:Row){const edited=row.edited_payload?{...suggestedAction(row.edited_payload),...row.edited_payload,acknowledgements:row.edited_payload.acknowledgements??Object.fromEntries((row.edited_payload.acknowledged_issues??[]).map((k:string)=>[k,true]))}:null;if(edited)delete edited.acknowledged_issues;return {id:row.id,document_id:row.document_id,job_id:row.job_id,generation:row.generation,version:Number(row.version),candidate_index:row.candidate_index,origin:row.origin,suggested:suggestedAction(row.payload),edited,draft_variants:row.draft_variants,issues:row.payload.issues??[],evidence:(row.payload.evidence??[]).map((v:Row)=>({...v,source_page_number:row.selected_pages?.[v.page_number-1]?.source_page_number??v.page_number,verified:row.payload.evidence_verified===true})),created_item_ids:(row.confirmed_variants??[]).map((v:Row)=>v.item_id)};}
async function hydratedCandidate(actor:Actor,row:Row){const job=await one(actor,'extraction_jobs',row.job_id);const doc=await one(actor,'documents',row.document_id);return candidateDto({...row,generation:job.generation,selected_pages:doc.selected_pages});}
async function enqueue(job:Row){
  const e=config();
  // The committed outbox is authoritative. Enqueue failure is recovered by Scheduler.
  try {if(e.mode==='local')await fetch(e.workerUrl+'/dispatch',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${e.workerToken}`},body:'{}',signal:AbortSignal.timeout(1500)});
    else {const {enqueueExtraction}=await import('../../worker/src/queue');await enqueueExtraction(job.id,job.generation);}
  }catch{/* Deliberately keep committed job/outbox; no payload logging. */}
}
async function* requestBytes(request:Request,signal:AbortSignal=AbortSignal.any([request.signal,AbortSignal.timeout(120000)])){const reader=request.body?.getReader();if(!reader)throw new AppError('INVALID_INPUT');const abort=()=>{void reader.cancel();};signal.addEventListener('abort',abort,{once:true});try{for(;;){signal.throwIfAborted();const next=await reader.read();signal.throwIfAborted();if(next.done)break;yield next.value;}}finally{signal.removeEventListener('abort',abort);reader.releaseLock();}}
export async function handle(request:Request):Promise<Response>{
 const requestId=randomUUID(); const responseHeaders=new Headers({'Cache-Control':'private, no-store','X-Request-Id':requestId});
 const respond=(data:unknown,status=200,extra?:HeadersInit)=>{const headers=new Headers(responseHeaders);headers.set('Content-Type','application/json; charset=utf-8');if(extra)new Headers(extra).forEach((v,k)=>headers.append(k,v));if(data&&typeof data==='object'&&'version' in data)headers.set('ETag',`"${(data as Row).version}"`);return new Response(JSON.stringify({data,meta:{request_id:requestId,server_time:new Date().toISOString()}}),{status,headers});};
 try{
  const e=config(),url=new URL(request.url),parts=url.pathname.split('/').filter(Boolean),method=request.method;
  if(method!=='GET'&&method!=='HEAD')checkCsrf(request);
  if(url.pathname==='/v1/status'&&method==='GET'){
    const token=csrf(request);responseHeaders.append('Set-Cookie',token.cookie);
    return respond({status:'operational',ai_available:true,mode:e.mode,csrf_token:token.value,version:'0.1.0',notice_version:'p0-v1',provider_config_version:e.providerConfigVersion,provider_region:e.providerRegion,providers:e.mode==='local'?[{name:'合成fixture adapter',region:'このPCのみ',retention:'外部送信なし'}]:[{name:'Google Cloud Vision / OpenAI Responses',region:e.providerRegion,retention:'設定した契約・保持条件を確認'}],notice:e.mode==='local'?'合成資料専用のローカル検証モードです。実際のOCR・AI送信やメール送信は行いません。':'外部OCR・AIを利用します。処理先と同意内容を確認してください。'});
  }
  if(parts[0]==='auth'){
    if(method!=='POST')throw new AppError('NOT_FOUND',404);const body=await json(request);
    if(parts[1]==='local-fixture'){
      if(Object.keys(body).some(k=>k!=='identity'))throw new AppError('INVALID_INPUT');
      const session=await localLogin(body.identity);responseHeaders.append('Set-Cookie',sessionCookie(session));return respond({authenticated:true,mode:'local',identity:body.identity});
    }
    if(parts[1]==='otp'){
      if(parts[2]==='request'){
        if(Object.keys(body).some(k=>k!=='email')||typeof body.email!=='string'||!/^\S+@\S+\.\S+$/.test(body.email)||body.email.length>254)throw new AppError('INVALID_INPUT');
        await throttle(request,body.email);await requestOtp(body.email);
        return respond({challenge_id:signedToken({kind:'otp',email:body.email,nonce:randomUUID()},600),retry_after_seconds:60,message:'送信可能な場合、確認コードをメールでお送りします。'});
      }
      if(parts[2]==='verify'){
        if(Object.keys(body).some(k=>!['challenge_id','code'].includes(k))||typeof body.code!=='string'||!/^\d{6,10}$/.test(body.code))throw new AppError('INVALID_INPUT');
        const challenge=readToken<Row>(body.challenge_id);if(challenge.kind!=='otp')throw new AppError('INVALID_INPUT');await throttle(request,challenge.email,true);
        const session=await verifyOtp(challenge.email,body.code);responseHeaders.append('Set-Cookie',sessionCookie(session));return respond({authenticated:true});
      }
    }
    if(parts[1]==='refresh'){const session=await refreshSession(request);await transaction(session,async()=>{});responseHeaders.append('Set-Cookie',sessionCookie(session));return respond({authenticated:true});}
    throw new AppError('NOT_FOUND',404);
  }
  if(parts[0]!=='v1')throw new AppError('NOT_FOUND',404);
  if(parts[1]==='fixtures'&&method==='GET'&&e.mode==='local'){
    if(!/^synthetic-notice\.(png|jpg|pdf)$/.test(parts[2]??''))throw new AppError('NOT_FOUND',404);
    const bytes=await fs.readFile(path.join(e.root,'tests/fixtures',parts[2]));return new Response(bytes,{headers:{...Object.fromEntries(responseHeaders),'Content-Type':parts[2].endsWith('pdf')?'application/pdf':parts[2].endsWith('png')?'image/png':'image/jpeg','Content-Disposition':`attachment; filename="${parts[2]}"`}});
  }
  const actor=await authenticate(request);
  if(parts[1]==='me'&&parts[2]==='bootstrap'&&method==='POST'){
    const body=await checkedBody(request,'bootstrapProfile');await command(actor,'bootstrap_profile',{...body,terms_version:'p0-v1',privacy_version:'p0-v1',idempotency_key:idempotency(request)});return respond(await profile(actor),201);
  }
  // Fail closed even for list paths with no rows or idempotent replays.
  await transaction(actor,async()=>{});
  if(parts[1]==='me'&&!parts[2]){
    if(method==='GET')return respond(await profile(actor));
    if(method==='PUT'){const body=await checkedBody(request,'updateMe');await command(actor,'update_profile',{...body,expected_version:matchVersion(request),idempotency_key:idempotency(request)});return respond(await profile(actor));}
  }
  if(parts[1]==='auth'&&parts[2]==='logout'&&method==='POST'){
    await command(actor,'logout_session',{});responseHeaders.append('Set-Cookie',clearSessionCookie());await providerLogout(actor);return respond({logged_out:true});
  }
  if(parts[1]==='auth'&&parts[2]==='recent-proof'&&method==='POST'){
    const b=await checkedBody(request,'createRecentAuthProof');
    const result=await command(actor,'recent_proof',{purpose:b.purpose==='household_delete'?'delete_household':'delete_account',target_id:b.target_id});
    return respond({recent_auth_token:result.id,expires_at:result.expires_at});
  }
  if(parts[1]==='households'&&method==='POST'){
    const b=await checkedBody(request,'createHousehold');return respond(version(await command(actor,'create_household',{...b,idempotency_key:idempotency(request)})),201);
  }
  if(parts[1]==='household'&&method==='GET')return respond(version(await household(actor)));
  if(parts[1]==='me'&&parts[2]==='consents'){
    if(method==='GET')return respond(await transaction(actor,async c=>(await c.query('SELECT * FROM sf.consents WHERE user_id=$1 ORDER BY purpose',[actor.userId])).rows.map(version)));
    if(method==='PUT'){const b=await checkedBody(request,'updateConsent');return respond(version(await command(actor,'update_consent',{...b,purpose:parts[3],expected_version:matchVersion(request),idempotency_key:idempotency(request)})));}
  }
  if(parts[1]==='imports'&&method==='POST'){
    const b=await checkedBody(request,'createImport');if(b.files.some((f:Row)=>f.media_type==='image/heic'))throw new AppError('UNSUPPORTED_FORMAT',415);
    const h=await household(actor);const doc=await command(actor,'register_document',{household_id:h.id,client_document_key:b.client_document_key,title:b.title,files:b.files.map((f:Row)=>({file_key:f.client_file_key,expected_bytes:f.byte_count,mime_type:f.media_type})),selected_pages:b.files.map((f:Row)=>({file_key:f.client_file_key,source_page_number:1,rotation:0})),idempotency_key:idempotency(request)});
    return respond({document:await documentDto(actor,doc),upload_targets:doc.upload_manifest.map((f:Row)=>({client_file_key:f.file_key,upload_url:`${e.origin}/v1/documents/${doc.id}/uploads/${f.file_key}`,expires_at:new Date(Date.now()+300000).toISOString(),method:'PUT',max_bytes:Number(f.expected_bytes),headers:{'Content-Type':f.mime_type,'X-Upload-Token':signedToken({...identity(actor),kind:'upload',document_id:doc.id,file_key:f.file_key,epoch:doc.deletion_epoch},300)}}))},201);
  }
  if(parts[1]==='documents'&&parts[2]){
    const id=parts[2];
    if(method==='GET'&&!parts[3])return respond(await documentDto(actor,await one(actor,'documents',id)));
    if(method==='PUT'&&!parts[3]){const b=await checkedBody(request,'updateDocumentMetadata');return respond(await documentDto(actor,await command(actor,'update_document_metadata',{...b,document_id:id,expected_version:matchVersion(request),idempotency_key:idempotency(request)})));}
    if(parts[3]==='uploads'&&method==='PUT'){
      const token=readToken<Row>(request.headers.get('x-upload-token')??'',actor);
      if(token.kind!=='upload'||token.document_id!==id||token.file_key!==parts[4])throw new AppError('FORBIDDEN',403);
      const claim=await command(actor,'claim_upload',{document_id:id,file_key:parts[4]});
      if(String(claim.document_epoch)!==String(token.epoch))throw new AppError('FORBIDDEN',403);
      const storage=storageFromEnv();const expected=Number(claim.file.expected_bytes);let sha:string;
      if(claim.completed){let count=0;const hash=createHash('sha256');for await(const bytes of requestBytes(request)){count+=bytes.length;if(count>expected)throw new AppError('PAYLOAD_TOO_LARGE',413);hash.update(bytes);}sha=hash.digest('hex');if(count!==expected||sha!==claim.file.actual_sha256)throw new AppError('IDEMPOTENCY_CONFLICT',409);}
      else {let stored=false;try{
        const result=await storage.put(claim.file.object_key,requestBytes(request),expected,AbortSignal.any([request.signal,AbortSignal.timeout(120000)]));stored=true;sha=result.sha256;
        await command(actor,'finalize_upload',{document_id:id,file_key:parts[4],lease_token:claim.lease_token,sha256:sha,received_bytes:result.byte_size});
      }catch(error){if(stored)await storage.remove(claim.file.object_key);throw error;}}
      const doc=await one(actor,'documents',id);return respond({document_id:id,client_file_key:parts[4],document_version:Number(doc.version),received_bytes:expected,sha256:sha,completed_at:new Date().toISOString()});
    }
    if(parts[3]==='upload-complete'&&method==='POST'){
      const b=await checkedBody(request,'completeUpload');void b;idempotency(request);const d=await one(actor,'documents',id);if(d.state!=='ready')throw new AppError('UPLOAD_INCOMPLETE',409);if(Number(d.version)!==matchVersion(request))throw new AppError('VERSION_CONFLICT',412);return respond(await documentDto(actor,d));
    }
    if(parts[3]==='selections'&&method==='PUT'){
      const b=await checkedBody(request,'setPageSelections');return respond(await documentDto(actor,await command(actor,'set_page_selections',{document_id:id,selected_pages:b.pages.map((p:Row)=>({file_key:p.client_file_key,source_page_number:p.source_page_number,rotation:p.rotation})),expected_version:matchVersion(request),idempotency_key:idempotency(request)})));
    }
    if(parts[3]==='extractions'&&method==='POST'){
      const b=await checkedBody(request,'startExtraction');const key=idempotency(request);const j=await command(actor,'request_extraction',{request_key:key,additional_usage_accepted:b.accept_additional_document_charge,document_id:id,expected_version:matchVersion(request),idempotency_key:key});await enqueue(j);return respond(jobDto(j),202);
    }
    if(parts[3]==='candidates'&&method==='GET'){
      await one(actor,'documents',id);const rows=await transaction(actor,async c=>(await c.query("SELECT c.*,j.generation,d.selected_pages FROM sf.extraction_candidates c JOIN sf.extraction_jobs j ON j.id=c.job_id JOIN sf.documents d ON d.id=c.document_id WHERE c.document_id=$1 AND j.generation=d.current_generation AND c.review_state<>'discarded' ORDER BY candidate_index",[id])).rows);return respond(rows.map(candidateDto));
    }
    if(parts[3]==='candidates'&&method==='POST'){
      const b=await checkedBody(request,'createManualCandidate');return respond(await hydratedCandidate(actor,await command(actor,'create_manual_candidate',{...b,document_id:id,idempotency_key:idempotency(request)})),201);
    }
    if(parts[3]==='confirmations'&&method==='POST'){
      const b=await checkedBody(request,'confirmDocument');if(b.selections.some((s:Row)=>s.operation!=='create'||s.variant_key!=='shared'))throw new AppError('P1_FEATURE');
      const result=await command(actor,'confirm_candidates',{document_id:id,expected_version:matchVersion(request),generation:b.generation,save_document_only:b.save_document_only,share_original_accepted:b.acknowledge_document_shared,idempotency_key:idempotency(request),selections:b.selections.map((s:Row)=>({candidate_id:s.candidate_id,expected_version:s.candidate_version,client_item_key:s.client_item_key,operation:s.operation,payload:validateAction(s.value)}))});
      return respond(result,201);
    }
    if(parts[3]==='original-access'&&method==='POST'){
      const d=await one(actor,'documents',id);if(d.original_state!=='available')throw new AppError('NOT_FOUND',404);
      const doc=await documentDto(actor,d);const access=signedToken({...identity(actor),kind:'original',document_id:id,epoch:d.deletion_epoch},60);
      return respond(doc.pages.map((p:Row)=>({page_number:p.page_number,expires_at:new Date(Date.now()+60000).toISOString(),url:`${e.origin}/v1/documents/${id}/pages/${p.page_number}/content?token=${access}`})));
    }
    if(parts[3]==='pages'&&parts[5]==='content'&&method==='GET'){
      const token=readToken<Row>(url.searchParams.get('token')??'',actor);const d=await one(actor,'documents',id);
      if(token.kind!=='original'||token.document_id!==id||String(token.epoch)!==String(d.deletion_epoch)||d.original_state!=='available'||d.original_expires_at&&Date.parse(d.original_expires_at)<Date.now())throw new AppError('NOT_FOUND',404);
      const p=await transaction(actor,async c=>(await c.query('SELECT object_key,media_type FROM sf.document_pages WHERE document_id=$1 AND page_number=$2',[id,Number(parts[4])])).rows[0]);if(!p)throw new AppError('NOT_FOUND',404);
      const bytes=await storageFromEnv().get(p.object_key);const latest=await one(actor,'documents',id);
      if(latest.original_state!=='available'||String(latest.deletion_epoch)!==String(token.epoch)||latest.original_expires_at&&Date.parse(latest.original_expires_at)<=Date.now())throw new AppError('NOT_FOUND',404);
      return new Response(new Uint8Array(bytes),{headers:{...Object.fromEntries(responseHeaders),'Content-Type':p.media_type,'Content-Disposition':'inline; filename="schoolflow-page.png"','Referrer-Policy':'no-referrer'}});
    }
  }
  if(parts[1]==='candidates'&&parts[2]){
    if(method==='PUT'){const b=await checkedBody(request,'updateCandidate');return respond(await hydratedCandidate(actor,await command(actor,'update_candidate',{candidate_id:parts[2],value:b.value,draft_variants:b.draft_variants,expected_version:matchVersion(request),idempotency_key:idempotency(request)})));}
    if(method==='DELETE'){await command(actor,'discard_candidate',{candidate_id:parts[2],expected_version:matchVersion(request),idempotency_key:idempotency(request)});return respond({discarded:true});}
  }
  if(parts[1]==='jobs'&&parts[2]){
    const j=await one(actor,'extraction_jobs',parts[2]);
    if(method==='GET')return respond(jobDto(j));
    if(parts[3]==='cancel'&&method==='POST'){await checkedBody(request,'cancelExtractionJob');const expectedJob=matchVersion(request);await command(actor,'cancel_extraction',{job_id:j.id,expected_job_version:expectedJob,document_id:j.document_id,idempotency_key:idempotency(request)});return respond(jobDto(await one(actor,'extraction_jobs',j.id)));}
    if(parts[3]==='retry'&&method==='POST'){const b=await checkedBody(request,'retryFailedExtraction');const expectedJob=matchVersion(request);const key=idempotency(request);const result=await command(actor,'request_extraction',{job_id:j.id,expected_job_version:expectedJob,request_key:key,additional_usage_accepted:b.accept_additional_document_charge,document_id:j.document_id,idempotency_key:key});await enqueue(result);return respond(jobDto(result),202);}
  }
  if(parts[1]==='items'&&method==='POST'&&!parts[2]){
    const b=await checkedBody(request,'createManualItem');const h=await household(actor);return respond(itemDto(await command(actor,'create_manual_item',{household_id:h.id,client_item_key:b.client_item_key,payload:validateAction(b.value),idempotency_key:idempotency(request)})),201);
  }
  if(parts[1]==='items'&&parts[2]){
    const item=await one(actor,'action_items',parts[2]);
    if(method==='GET'&&!parts[3])return respond(itemDto((await withItemEvidence(actor,[item]))[0]));
    if(parts[3]==='calendar-preview'&&method==='GET')return respond(calendarPreview(item));
    if(parts[3]==='calendar-exports'){
      if(method==='GET')return respond(await transaction(actor,async c=>(await c.query('SELECT * FROM sf.calendar_exports WHERE item_id=$1 ORDER BY created_at DESC',[item.id])).rows));
      if(method==='POST'){
        const b=await checkedBody(request,'prepareCalendarExport');if(b.mode!=='ics'||b.platform!=='web')throw new AppError('P1_FEATURE');
        createIcs(item,'validation',b.options);
        const output=await command(actor,'prepare_calendar_export',{item_id:item.id,expected_version:matchVersion(request),mode:'ics',platform:'web',options:b.options,acknowledge_duplicate_possible:b.acknowledge_duplicate_possible,idempotency_key:idempotency(request)});
        return respond({...output,version:Number(output.version??1),ics_text:createIcs(item,output.uid??output.calendar_uid??`${item.id}@schoolflow`,b.options)},201);
      }
    }
  }
  if(parts[1]==='calendar-exports'&&parts[3]==='result'&&method==='POST'){
    const b=await checkedBody(request,'recordCalendarResult');if(b.result==='save_confirmed')throw new AppError('INVALID_INPUT');return respond(await command(actor,'record_calendar_result',{...b,export_id:parts[2],expected_version:matchVersion(request),idempotency_key:idempotency(request)}));
  }
  if((parts[1]==='items'||parts[1]==='documents')&&!parts[2]&&method==='GET'){
    const table=parts[1]==='items'?'action_items':'documents';const h=await household(actor);const limit=Math.min(100,Math.max(1,Number(url.searchParams.get('limit')??50)));
    if(!Number.isInteger(limit))throw new AppError('INVALID_INPUT');const cursorText=url.searchParams.get('cursor');let cursor:Row|null=null;
    if(cursorText){cursor=readToken<Row>(cursorText,actor);if(cursor.kind!==table||cursor.household_id!==h.id)throw new AppError('INVALID_INPUT');}
    const rows=await transaction(actor,async c=>(await c.query(`SELECT * FROM sf.${table} WHERE household_id=$1 AND deleted_at IS NULL AND ($2::timestamptz IS NULL OR (created_at,id)<($2::timestamptz,$3::uuid)) ORDER BY created_at DESC,id DESC LIMIT $4`,[h.id,cursor?.created_at??null,cursor?.id??null,limit+1])).rows);
    const more=rows.length>limit;rows.splice(limit);const last=rows.at(-1);const data=table==='documents'?await Promise.all(rows.map(r=>documentDto(actor,r))):(await withItemEvidence(actor,rows)).map(itemDto);
    const res=respond(data);const payload=await res.json();payload.page={has_more:more,next_cursor:more&&last?signedToken({...identity(actor),kind:table,household_id:h.id,created_at:last.created_at,id:last.id},3600):null};return new Response(JSON.stringify(payload),{headers:res.headers});
  }
  if(parts[1]==='dashboard'&&method==='GET'){
    const rows=await transaction(actor,async c=>(await c.query("SELECT * FROM sf.action_items WHERE deleted_at IS NULL AND status IN ('open','in_progress') ORDER BY created_at DESC LIMIT 101")).rows);
    const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'});const end=new Date(Date.now()+7*86400000).toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'});
    const mapped=(await withItemEvidence(actor,rows.slice(0,100))).map(itemDto);const date=(item:Row)=>{const i=item.value;return i.type==='event'?(i.start_date??(i.start_at?new Date(i.start_at).toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'}):null)):i.due_date;};
    const count=await transaction(actor,async c=>(await c.query("SELECT count(*)::int AS n FROM sf.documents WHERE state='review_required'")).rows[0].n);
    return respond({today:mapped.filter(i=>date(i)===today),upcoming:mapped.filter(i=>date(i)>today&&date(i)<=end),overdue:mapped.filter(i=>date(i)&&date(i)<today),undated:mapped.filter(i=>i.value.date_mode==='unknown'),review_document_count:count,truncated:rows.length>100,synced_at:new Date().toISOString()});
  }
  if(parts[1]==='usage'&&method==='GET'){
    const h=await household(actor);const usage=await command(actor,'usage_snapshot',{household_id:h.id});const p=usage.period;if(!p)throw new AppError('NOT_FOUND',404);
    const expired=Date.parse(p.ends_at)<=Date.now();
    return respond({plan:'pilot',period_start:p.starts_at,period_end:p.ends_at,document_limit:p.allowance_documents,page_limit:p.allowance_pages,documents_used:p.consumed_documents,pages_used:p.consumed_pages,documents_reserved:p.reserved_documents,pages_reserved:p.reserved_pages,incomplete_import_count:usage.pending_uploads,incomplete_import_limit:2,daily_attempts_used:usage.daily_attempts,daily_attempt_limit:usage.daily_attempt_limit,processing_count:usage.active_jobs,processing_limit:2,ai_available:usage.ai_enabled&&!expired,limit_reason:!usage.ai_enabled?'budget':expired?'monthly_documents':null});
  }
  if(parts[1]==='deletions'&&parts[2]==='preview'&&method==='POST'){
    const b=await checkedBody(request,'previewDeletion');const mapping:Record<string,string>={document_original:'documents',document_with_items:'documents',item:'action_items',household:'households',account:'profiles'};
    if(!mapping[b.target_type])throw new AppError('P1_FEATURE');if(b.target_type==='account'&&b.target_id!==actor.userId)throw new AppError('FORBIDDEN',403);
    const target=await one(actor,mapping[b.target_type],b.target_id);
    const counts=await transaction(actor,async c=>{
      const documents=b.target_type.startsWith('document_')?1:b.target_type==='household'?(await c.query('SELECT count(*)::int AS n FROM sf.documents WHERE household_id=$1 AND deleted_at IS NULL',[b.target_id])).rows[0].n:0;
      const items=b.target_type==='item'?1:b.target_type==='household'?(await c.query('SELECT count(*)::int AS n FROM sf.action_items WHERE household_id=$1 AND deleted_at IS NULL',[b.target_id])).rows[0].n:b.target_type.startsWith('document_')?(await c.query('SELECT count(*)::int AS n FROM sf.action_items WHERE source_document_id=$1 AND deleted_at IS NULL',[b.target_id])).rows[0].n:0;
      return {document_count:documents,item_count:b.target_type==='document_original'?0:items,shared_items_retained:b.target_type==='document_original'?items:0};
    });
    return respond({...counts,target_version:Number(target.version),warning_codes:['EXTERNAL_CALENDAR_UNCHANGED'],preview_token:signedToken({...identity(actor),kind:'deletion',...b,version:Number(target.version)},600),expires_at:new Date(Date.now()+600000).toISOString(),target_type:b.target_type,target_id:b.target_id,requires_recent_auth:['account','household'].includes(b.target_type),summary:b.target_type==='document_original'?'原本・OCR・候補を削除します。確定項目は残ります。':'選択した対象を削除します。所有者のアカウント削除前に家庭を削除してください。',external_calendar_notice:'保存済みの外部カレンダーは個別に削除してください。'});
  }
  if(parts[1]==='deletions'&&!parts[2]&&method==='POST'){
    const b=await checkedBody(request,'requestDeletion');const preview=readToken<Row>(b.preview_token,actor);if(preview.kind!=='deletion')throw new AppError('INVALID_INPUT');
    const scopes:Record<string,string>={document_original:'original',document_with_items:'document_and_items',item:'item',household:'household',account:'account'};
    const result=await command(actor,'request_deletion',{scope:scopes[preview.target_type],target_id:preview.target_id,expected_version:preview.version,recent_proof:b.recent_auth_token,idempotency_key:idempotency(request)});
    if(preview.target_type==='account')responseHeaders.append('Set-Cookie',clearSessionCookie());return respond(deletionDto(result),202);
  }
  if(parts[1]==='deletions'&&parts[2]&&method==='GET')return respond(deletionDto(await command(actor,'get_deletion_status',{deletion_id:parts[2]})));
  if(parts[1]==='analytics'&&parts[2]==='events'&&method==='POST'){
    const b=await checkedBody(request,'recordAnalytics');const names:Record<string,string>={document_import_started:'import_started',review_opened:'review_opened',item_confirmed:'item_confirmed',calendar_handoff:'calendar_handoff'};
    for(const event of b.events)if(names[event.name])await command(actor,'record_analytics',{event:names[event.name],event_id:event.event_id,properties:event.properties});return respond({accepted:true});
  }
  throw new AppError('NOT_FOUND',404);
 }catch(error){const app=asAppError(error);if(app.status===500)console.error(JSON.stringify({event:'request_failed',request_id:requestId,code:app.code}));return new Response(JSON.stringify({error:{code:app.code,message:messages[app.code]??(app.status===429?'利用上限に達しました。閲覧・手入力・削除は引き続き利用できます。':'入力または処理状態を確認してください。'),retryable:app.retryable,field_errors:[],request_id:requestId}}),{status:app.status,headers:{...Object.fromEntries(responseHeaders),'Content-Type':'application/json'}});}
}
