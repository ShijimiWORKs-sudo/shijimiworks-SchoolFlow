import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';

const origin=process.env.SF_TEST_APP_ORIGIN??'http://127.0.0.1:3000';
type Json=Record<string,any>;
class BrowserSession {
  cookies=new Map<string,string>();csrf='';
  async request(path:string,options:{method?:string;body?:unknown;headers?:Record<string,string>;omitCsrf?:boolean;omitOrigin?:boolean}={}) {
    const method=options.method??'GET';const headers:Record<string,string>={cookie:[...this.cookies].map(([k,v])=>`${k}=${v}`).join('; ')};
    if(method!=='GET'&&method!=='HEAD'){
      if(!options.omitOrigin)headers.origin=origin;
      if(!options.omitCsrf)headers['x-csrf-token']=this.csrf;
      headers['idempotency-key']=randomUUID();
    }
    let body:BodyInit|undefined;
    if(options.body instanceof Uint8Array)body=new Uint8Array(options.body);
    else if(options.body!==undefined){body=JSON.stringify(options.body);headers['content-type']='application/json';}
    Object.assign(headers,options.headers??{});
    const response=await fetch(new URL(path,origin),{method,headers,body,redirect:'manual',signal:AbortSignal.timeout(20_000)});
    for(const cookie of response.headers.getSetCookie()){const part=cookie.split(';')[0];const index=part.indexOf('=');this.cookies.set(part.slice(0,index),part.slice(index+1));}
    const isJson=response.headers.get('content-type')?.includes('application/json');
    const value=isJson?await response.json() as Json:undefined;
    const bytes=isJson?undefined:new Uint8Array(await response.arrayBuffer());
    return {status:response.status,data:value?.data as any,error:value?.error as Json|undefined,headers:response.headers,bytes};
  }
  copy(){const client=new BrowserSession();client.cookies=new Map(this.cookies);client.csrf=this.csrf;return client;}
}
function requireStatus(response:{status:number;error?:Json},status:number,label:string){assert.equal(response.status,status,`${label}: status=${response.status}, code=${response.error?.code??'none'}`);}
async function authenticated(identity:'parent-a'|'parent-b'){
  const client=new BrowserSession();const status=await client.request('/v1/status');requireStatus(status,200,'status');assert.equal(status.data.mode,'local','This test only writes synthetic local fixtures.');client.csrf=status.data.csrf_token;
  const login=await client.request('/auth/local-fixture',{method:'POST',body:{identity}});requireStatus(login,200,'local fixture sign-in');
  const sessionHeader=login.headers.getSetCookie().find(value=>value.startsWith('sf_session='));assert(Boolean(sessionHeader?.includes('HttpOnly')&&sessionHeader.includes('SameSite=Strict')),'session cookie must be HttpOnly and SameSite=Strict');
  const profile=await client.request('/v1/me/bootstrap',{method:'POST',body:{display_name:identity==='parent-a'?'検証利用者A':'検証利用者B'}});requireStatus(profile,201,'bootstrap');
  if(!profile.data.household_id)requireStatus(await client.request('/v1/households',{method:'POST',body:{name:`API合成検証家庭${identity}`,timezone:'Asia/Tokyo'}}),201,'household');
  return client;
}
function manualValue(title:string){return{type:'task',title,description:'HTTP隔離試験の合成データ',scope:'household',child_ids:[],assignee_id:null,status:'open',date_mode:'date',due_date:'2027-04-21',due_time:null,start_date:null,end_date:null,start_at:null,end_at:null,timezone:'Asia/Tokyo',required_on:null,prepare_on:null,date_expression:'2027年4月21日',condition_text:'',amount_jpy:null,amount_basis:'not_applicable',payment_method_note:'',checklist:[],acknowledgements:{}};}
const icsBody=(title:string)=>({mode:'ics',platform:'web',options:{presentation:'original',confirmed_end_date:null,confirmed_end_at:null,title,notes:''},acknowledge_duplicate_possible:true});
async function removeOwn(client:BrowserSession,target_type:'item'|'document_original',target_id:string){
  const preview=await client.request('/v1/deletions/preview',{method:'POST',body:{target_type,target_id}});if(preview.status===404)return;
  requireStatus(preview,200,'own deletion preview');
  requireStatus(await client.request('/v1/deletions',{method:'POST',body:{preview_token:preview.data.preview_token,acknowledge_irreversible:true,recent_auth_token:null}}),202,'own deletion');
}

test('Actual HTTP BFF: sessions, CSRF, household isolation, unpublished candidates, private originals and ICS',{timeout:180_000,concurrency:false},async t=>{
  const checks:Array<{check:string;status:number}>=[];const note=(check:string,response:{status:number})=>checks.push({check,status:response.status});
  const anonymous=new BrowserSession();
  await t.test('anonymous requests are denied and state changes require Origin plus CSRF',async()=>{
    const noAuth=await anonymous.request('/v1/items');requireStatus(noAuth,401,'anonymous items');note('anonymous_items',noAuth);
    const status=await anonymous.request('/v1/status');requireStatus(status,200,'status');anonymous.csrf=status.data.csrf_token;
    const missing=await anonymous.request('/auth/local-fixture',{method:'POST',body:{identity:'parent-a'},omitCsrf:true});requireStatus(missing,403,'missing CSRF');note('missing_csrf',missing);
    const foreign=await anonymous.request('/auth/local-fixture',{method:'POST',body:{identity:'parent-a'},headers:{origin:'https://attacker.invalid'}});requireStatus(foreign,403,'foreign Origin');note('foreign_origin',foreign);
    const omitted=await anonymous.request('/auth/local-fixture',{method:'POST',body:{identity:'parent-a'},omitOrigin:true});requireStatus(omitted,403,'missing Origin');note('missing_origin',omitted);
  });
  const a=await authenticated('parent-a'),b=await authenticated('parent-b');const ownedItems:string[]=[];let documentId:string|undefined;let originalUrl:string|undefined;
  try{
    const itemBody={client_item_key:randomUUID(),value:manualValue(`HTTP隔離 ${randomUUID()}`)};
    let item:Json;
    await t.test('unknown fields rejected; manual item roundtrip and cross-household paths isolated',async()=>{
      const unknown=await a.request('/v1/items',{method:'POST',body:{...itemBody,is_admin:true}});assert([400,422].includes(unknown.status));note('unknown_field',unknown);
      const created=await a.request('/v1/items',{method:'POST',body:itemBody});requireStatus(created,201,'manual create');item=created.data;ownedItems.push(item.id);note('manual_create',created);
      requireStatus(await a.request(`/v1/items/${item.id}`),200,'own item read');
      const foreign=await b.request(`/v1/items/${item.id}`);requireStatus(foreign,404,'other household item');note('cross_item',foreign);
      const foreignCalendar=await b.request(`/v1/items/${item.id}/calendar-exports`,{method:'POST',body:icsBody(item.value.title),headers:{'if-match':`"${item.version}"`}});requireStatus(foreignCalendar,404,'other household ICS');note('cross_ics',foreignCalendar);
      const foreignDelete=await b.request('/v1/deletions/preview',{method:'POST',body:{target_type:'item',target_id:item.id}});requireStatus(foreignDelete,404,'other household deletion');note('cross_delete',foreignDelete);
      const wrongBody=await a.request(`/v1/items/${item.id}/calendar-exports`,{method:'POST',body:{...icsBody(item.value.title),household_id:randomUUID()},headers:{'if-match':`"${item.version}"`}});assert([400,422].includes(wrongBody.status));
      const calendar=await a.request(`/v1/items/${item.id}/calendar-exports`,{method:'POST',body:icsBody(item.value.title),headers:{'if-match':`"${item.version}"`}});requireStatus(calendar,201,'own ICS');assert.match(calendar.data.ics_text,/BEGIN:VCALENDAR/);assert.match(calendar.data.ics_text,/DTSTART;VALUE=DATE:20270421/);assert.equal((calendar.data.ics_text.match(/BEGIN:VEVENT/g)??[]).length,1);assert(calendar.data.ics_text.includes(item.value.title));note('own_ics',calendar);
    });
    await t.test('synthetic extraction remains private and unconfirmed candidates cannot enter items or ICS',async()=>{
      const status=await a.request('/v1/status');a.csrf=status.data.csrf_token;
      const consents=await a.request('/v1/me/consents');requireStatus(consents,200,'consents');
      const consent=(consents.data as Json[]).find(c=>c.purpose==='ai_processing');
      if(!consent?.accepted)requireStatus(await a.request('/v1/me/consents/ai_processing',{method:'PUT',headers:{'if-match':`"${consent?.version??0}"`},body:{accepted:true,notice_version:status.data.notice_version,provider_config_version:status.data.provider_config_version}}),200,'fixture processing consent');
      const bytes=await readFile(new URL('../fixtures/synthetic-notice.jpg',import.meta.url));const fileKey=randomUUID();
      const registered=await a.request('/v1/imports',{method:'POST',body:{client_document_key:randomUUID(),title:`HTTP合成資料 ${randomUUID()}`,files:[{client_file_key:fileKey,media_type:'image/jpeg',byte_count:bytes.length}]}});requireStatus(registered,201,'register fixture');documentId=registered.data.document.id;
      const target=registered.data.upload_targets[0];const upload=await a.request(target.upload_url,{method:'PUT',body:bytes,headers:target.headers});requireStatus(upload,200,'authenticated upload');
      const doc=await a.request(`/v1/documents/${documentId}`);requireStatus(doc,200,'document after upload');
      requireStatus(await a.request(`/v1/documents/${documentId}/upload-complete`,{method:'POST',headers:{'if-match':`"${doc.data.version}"`},body:{uploaded_file_keys:[fileKey]}}),200,'complete upload');
      const extraction=await a.request(`/v1/documents/${documentId}/extractions`,{method:'POST',headers:{'if-match':`"${doc.data.version}"`},body:{purpose:'initial',provider_config_version:status.data.provider_config_version,accept_additional_document_charge:false}});requireStatus(extraction,202,'extraction');
      let job=extraction.data;const deadline=Date.now()+90_000;
      while(!['succeeded','failed','cancelled'].includes(job.status)&&Date.now()<deadline){await new Promise(resolve=>setTimeout(resolve,500));const poll=await a.request(`/v1/jobs/${job.id}`);requireStatus(poll,200,'job poll');job=poll.data;}
      assert.equal(job.status,'succeeded',`fixture extraction status=${job.status}, error=${job.error_code??'none'}`);
      const candidates=await a.request(`/v1/documents/${documentId}/candidates`);requireStatus(candidates,200,'own candidates');assert(candidates.data.length>0);const candidate=candidates.data[0];
      const items=await a.request('/v1/items?limit=100');requireStatus(items,200,'confirmed list');assert(!(items.data as Json[]).some(value=>value.source_document_id===documentId));
      const currentItem=await a.request(`/v1/items/${ownedItems[0]}`);requireStatus(currentItem,200,'confirmed item remains available');
      const confirmedIcs=await a.request(`/v1/items/${ownedItems[0]}/calendar-exports`,{method:'POST',body:icsBody(currentItem.data.value.title),headers:{'if-match':`"${currentItem.data.version}"`}});requireStatus(confirmedIcs,201,'confirmed-only ICS');assert.equal((confirmedIcs.data.ics_text.match(/BEGIN:VEVENT/g)??[]).length,1);assert(!confirmedIcs.data.ics_text.includes(candidate.suggested.title),'pending candidate must not enter confirmed-item ICS');note('confirmed_only_ics',confirmedIcs);
      const candidateIcs=await a.request(`/v1/items/${candidate.id}/calendar-exports`,{method:'POST',body:icsBody(candidate.suggested.title),headers:{'if-match':`"${candidate.version}"`}});requireStatus(candidateIcs,404,'unconfirmed candidate ICS');note('candidate_ics',candidateIcs);
      for(const [label,path]of[['cross_document',`/v1/documents/${documentId}`],['cross_candidates',`/v1/documents/${documentId}/candidates`],['cross_job',`/v1/jobs/${job.id}`]]){const denied=await b.request(path);requireStatus(denied,404,label);note(label,denied);}
      const deniedCandidate=await b.request(`/v1/candidates/${candidate.id}`,{method:'DELETE',headers:{'if-match':`"${candidate.version}"`}});requireStatus(deniedCandidate,404,'cross candidate mutation');note('cross_candidate_mutation',deniedCandidate);
      const deniedOriginal=await b.request(`/v1/documents/${documentId}/original-access`,{method:'POST',body:{}});requireStatus(deniedOriginal,404,'cross original access');note('cross_original_access',deniedOriginal);
      const access=await a.request(`/v1/documents/${documentId}/original-access`,{method:'POST',body:{}});requireStatus(access,200,'own original access');assert(access.data.length===1);originalUrl=access.data[0].url;
      const ownOriginal=await a.request(originalUrl!);requireStatus(ownOriginal,200,'own original');assert.match(ownOriginal.headers.get('cache-control')??'',/no-store/);assert((ownOriginal.bytes?.length??0)>0);note('own_original',ownOriginal);
      const transferred=await b.request(originalUrl!);assert([403,404].includes(transferred.status));note('transferred_original_url',transferred);
      requireStatus(await anonymous.request(originalUrl!),401,'original without session');
      const after=await a.request(`/v1/documents/${documentId}/candidates`);assert.equal(after.data.length,candidates.data.length,'cross-household mutation must have no side effect');
    });
    await t.test('deletion invalidates earlier original URL immediately without deleting unrelated manual item',async()=>{
      assert(documentId&&originalUrl,'fixture document setup');await removeOwn(a,'document_original',documentId!);
      const old=await a.request(originalUrl!);assert([403,404].includes(old.status));note('deleted_original_url',old);
      requireStatus(await a.request(`/v1/items/${ownedItems[0]}`),200,'independent confirmed item survives');
    });
    await t.test('logout revokes the old cookie while another session remains valid',async()=>{
      const isolated=await authenticated('parent-a');const old=isolated.copy();
      const logout=await isolated.request('/v1/auth/logout',{method:'POST',body:{}});requireStatus(logout,200,'logout');note('logout',logout);
      const reused=await old.request('/v1/items');requireStatus(reused,401,'old cookie after logout');note('revoked_cookie',reused);
      requireStatus(await a.request('/v1/items'),200,'independent A session');requireStatus(await b.request('/v1/items'),200,'independent B session');
    });
  }finally{
    if(documentId)await removeOwn(a,'document_original',documentId).catch(()=>undefined);
    for(const itemId of ownedItems)await removeOwn(a,'item',itemId);
    await a.request('/v1/auth/logout',{method:'POST',body:{}});await b.request('/v1/auth/logout',{method:'POST',body:{}});
    t.diagnostic(JSON.stringify({environment:`Windows / HTTP ${origin} / real PostgreSQL roles / synthetic local adapter`,checks}));
  }
});
