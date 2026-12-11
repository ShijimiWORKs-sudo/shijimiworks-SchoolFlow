import test from 'node:test';
import assert from 'node:assert/strict';
import {createParentRepository,emptyParentValue,PARENT_STORAGE_KEY,ParentError,type ParentRepository,type ParentRuntime,type ParentValue,type StringStore,type ParentCandidate,type CalendarTarget,type CalendarPlan} from '../../apps/mobile/src/parent';

class MemoryStore implements StringStore {
  values=new Map<string,string>();writes=0;failRead=false;failWrite=false;throwAfterWrite=false;
  async getItem(key:string){if(this.failRead)throw new Error('device read failure');return this.values.get(key)??null;}
  async setItem(key:string,value:string){if(this.failWrite)throw new Error('device write failure');this.values.set(key,value);this.writes++;if(this.throwAfterWrite)throw new Error('response lost after commit');}
  async removeItem(key:string){this.values.delete(key);}
}
function setup(store=new MemoryStore()){let n=0;const runtime:ParentRuntime={id:()=>`parent-${++n}`,now:()=> '2026-12-11T04:00:00.000Z'};return{store,runtime,repo:createParentRepository(store,runtime)};}
async function ready(repo:ParentRepository){const result=await repo.load();if(result.status!=='ready')throw new Error(result.message);return result.state;}
const value=(title='学校説明会'):ParentValue=>({...emptyParentValue(),title,date:'2027-05-20',location:'体育館',notes:'家庭だけの注意書き',amountYen:1200});
const target:CalendarTarget={id:'calendar-family',title:'家族の共有',accountName:'synthetic@example.invalid',accountType:'synthetic',owner:'合成保護者',sourceId:'source-1',sourceName:'合成テスト',isLocal:false,signature:'calendar-signature'};
const input=(text='授業参観 2027年1月22日(金) 午後1時から午後2時\n参加票の提出期限は2027年1月15日(金)')=>({title:'保護者向け合成プリント',media:[{id:'private-media-1',mime:'application/pdf' as const,pageCount:3,synthetic:true}],pages:[{pageNumber:2,text}]});
const selection=(candidate:ParentCandidate,override?:Partial<ParentValue>)=>({candidateId:candidate.id,revision:candidate.revision,value:{...candidate.original,...override},acknowledgedIssues:candidate.issues.map(i=>i.code)});
const code=(wanted:string)=>(error:unknown)=>error instanceof ParentError&&error.code===wanted;
const plan=(ids:string[],revisions:Record<string,number>,overrides:Partial<CalendarPlan>={}):CalendarPlan=>({itemIds:ids,expectedRevisions:revisions,target,consent:true,action:'create',includeLocation:false,includeNotes:false,confirmedExternalChange:false,...overrides});
async function manualAndSettings(repo:ParentRepository){const created=await repo.createManual(value(),'manual-1');const item=created.state.items[0];await repo.setCalendarSettings(target,true,false);return item;}

test('selected confirmation is durable, editable, evidenced and idempotent across restart',async()=>{
  const {repo,store,runtime}=setup();assert.equal((await ready(repo)).items.length,0);assert.equal(store.writes,0);
  const imported=await repo.importDocument(input(),'import-1'),doc=imported.state.documents[0];assert.equal(doc.extraction.candidates.length,2);assert.equal(doc.media[0].synthetic,true);assert.equal(imported.state.items.length,0);
  const first=doc.extraction.candidates[0],corrected={...first.original,title:'訂正した参観',location:'2年教室'};
  const edited=await repo.editCandidate(doc.id,first.id,corrected,1,'edit-1');const updated=edited.state.documents[0],draft=updated.extraction.candidates[0];assert.equal(updated.candidateEdits.length,1);assert.equal(draft.original.title,first.original.title);
  const confirmed=await repo.confirm(doc.id,[selection(draft,corrected)],updated.revision,'confirm-1');assert.equal(confirmed.state.items.length,1);assert.equal(confirmed.state.items[0].value.title,corrected.title);assert.equal(confirmed.state.items[0].calendar.status,'not_registered');assert.ok(confirmed.state.items[0].evidence.length);
  const restarted=createParentRepository(store,runtime);assert.deepEqual(await ready(restarted),confirmed.state);
  const replay=await restarted.confirm(doc.id,[selection(draft,corrected)],updated.revision,'confirm-1');assert.equal(replay.state.items.length,1);assert.deepEqual(replay.itemIds,confirmed.itemIds);
  assert.equal(replay.state.documents[0].extraction.candidates[1].confirmedItemId,null);
});

test('OCR original remains immutable through text correction and re-extraction; confirmed values stay independent',async()=>{
  const {repo}=setup();const imported=await repo.importDocument(input(),'import-1');let doc=imported.state.documents[0];const candidate=doc.extraction.candidates[0];
  const confirmed=await repo.confirm(doc.id,[selection(candidate)],doc.revision,'confirm-1');const saved=confirmed.state.items[0];doc=confirmed.state.documents[0];
  const corrected=await repo.correctText(doc.id,2,'授業参観 2027年1月29日(金) 午後1時から午後2時',doc.revision,'text-1');doc=corrected.state.documents[0];assert.equal(doc.extraction.candidates.length,0);assert.equal(doc.extraction.issues[0].code,'REEXTRACT_REQUIRED');assert.equal(doc.originalPages[0].text,input().pages[0].text);assert.equal(doc.textEdits[0].before,input().pages[0].text);
  const extracted=await repo.reextract(doc.id,{},doc.revision,'extract-1');doc=extracted.state.documents[0];assert.equal(doc.extraction.candidates[0].original.date,'2027-01-29');assert.equal(extracted.state.items[0].value.date,saved.value.date);
  for(const e of doc.extraction.candidates[0].evidence)assert.equal(doc.pages[0].text.slice(e.start,e.end),e.excerpt);
  await assert.rejects(repo.correctText(doc.id,2,'変更',1,'stale-text'),code('REVISION_CONFLICT'));
});

test('uncertainty requires acknowledgement and weekday contradiction requires correction or unknown date',async()=>{
  const {repo}=setup();const imported=await repo.importDocument(input('授業参観 2027年1月22日(月) 午後1時から午後2時'),'import-1');const doc=imported.state.documents[0],candidate=doc.extraction.candidates[0];
  await assert.rejects(repo.confirm(doc.id,[selection(candidate)],doc.revision,'wrong-date'),code('DATE_CORRECTION_REQUIRED'));
  await assert.rejects(repo.confirm(doc.id,[{...selection(candidate,{date:null}),acknowledgedIssues:[]}],doc.revision,'unreviewed'),code('REVIEW_REQUIRED'));
  const confirmed=await repo.confirm(doc.id,[selection(candidate,{date:null})],doc.revision,'unknown-date');assert.equal(confirmed.state.items[0].value.date,null);assert.equal(confirmed.state.items[0].calendar.status,'not_registered');
});

test('corrupt, unknown-version and inaccessible storage are never silently emptied or rewritten',async()=>{
  const {repo,store}=setup();for(const raw of ['{bad',JSON.stringify({schemaVersion:99}),JSON.stringify({schemaVersion:1,unexpected:true})]){store.values.set(PARENT_STORAGE_KEY,raw);const result=await repo.load();assert.ok(['corrupt','unsupported'].includes(result.status));await assert.rejects(repo.createManual(value(),'manual-1'),code('STORAGE_UNAVAILABLE'));assert.equal(store.values.get(PARENT_STORAGE_KEY),raw);assert.equal(store.writes,0);}
  store.failRead=true;assert.equal((await repo.load()).status,'unavailable');await assert.rejects(repo.createManual(value(),'manual-2'),code('STORAGE_UNAVAILABLE'));assert.equal(store.writes,0);
});

test('strict persisted validation rejects nested unknown fields, bad evidence and broken references',async()=>{
  const {repo,store}=setup();await repo.importDocument(input(),'import-1');const raw=store.values.get(PARENT_STORAGE_KEY)!;
  for(const mutate of [(s:any)=>{s.documents[0].media[0].publicUrl='https://example.invalid';},(s:any)=>{s.documents[0].extraction.candidates[0].evidence[0].excerpt='wrong';},(s:any)=>{s.documents[0].extraction.candidates[0].confirmedItemId='missing';},(s:any)=>{s.settings.calendarConsent='yes';}]){const s=JSON.parse(raw);mutate(s);store.values.set(PARENT_STORAGE_KEY,JSON.stringify(s));assert.equal((await repo.load()).status,'corrupt');}
});

test('write failure is visible and post-commit interruption can be retried without duplicates',async()=>{
  const {repo,store,runtime}=setup();store.failWrite=true;await assert.rejects(repo.createManual(value(),'manual-1'),code('SAVE_FAILED'));assert.equal((await ready(repo)).items.length,0);
  store.failWrite=false;store.throwAfterWrite=true;await assert.rejects(repo.createManual(value(),'manual-1'),code('SAVE_FAILED'));store.throwAfterWrite=false;
  const replay=await createParentRepository(store,runtime).createManual(value(),'manual-1');assert.equal(replay.state.items.length,1);assert.equal(store.writes,1);
  await assert.rejects(repo.createManual(value('異なる内容'),'manual-1'),code('OPERATION_CONFLICT'));
});

test('serialized concurrent operations preserve all writes and reject stale revisions',async()=>{
  const {repo,store,runtime}=setup();const second=createParentRepository(store,runtime);await Promise.all(Array.from({length:10},(_,i)=>(i%2?repo:second).createManual(value(`項目${i}`),`manual-${i}`)));assert.equal((await ready(repo)).items.length,10);
  const first=(await ready(repo)).items[0];const results=await Promise.allSettled([repo.updateItem(first.id,value('訂正A'),first.revision,'update-a'),second.updateItem(first.id,value('訂正B'),first.revision,'update-b')]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal((await ready(repo)).items[0].revision,2);
});

test('original/media deletion is durable and separate from confirmed items and external state',async()=>{
  const {repo,store,runtime}=setup();const imported=await repo.importDocument(input(),'import-1');const doc=imported.state.documents[0];const confirmed=await repo.confirm(doc.id,[selection(doc.extraction.candidates[0])],doc.revision,'confirm-1');const saved=confirmed.state.items[0];
  const deleted=await repo.deleteOriginals(doc.id,'original-delete');assert.deepEqual(deleted.state.pendingMediaDeletion,['private-media-1']);assert.equal(deleted.state.items[0].value.title,saved.value.title);assert.equal(deleted.state.items[0].evidence.length,0);const tombstone=deleted.state.documents[0];for(const entries of [tombstone.media,tombstone.pages,tombstone.originalPages,tombstone.textEdits,tombstone.candidateEdits,tombstone.extraction.candidates])assert.equal(entries.length,0);
  assert.deepEqual((await ready(createParentRepository(store,runtime))).pendingMediaDeletion,['private-media-1']);store.failWrite=true;await assert.rejects(repo.completeMediaDeletion(['private-media-1']),code('SAVE_FAILED'));store.failWrite=false;assert.equal((await ready(repo)).pendingMediaDeletion.length,1);await repo.completeMediaDeletion(['private-media-1']);assert.equal((await ready(repo)).pendingMediaDeletion.length,0);
  await assert.rejects(repo.reextract(doc.id,{},tombstone.revision,'extract-deleted'),code('ORIGINAL_DELETED'));
});

test('deleting a confirmed item never re-creates it via old receipt or re-extraction',async()=>{
  const {repo}=setup();const imported=await repo.importDocument(input(),'import-1');const doc=imported.state.documents[0],selected=[selection(doc.extraction.candidates[0])];const confirmed=await repo.confirm(doc.id,selected,doc.revision,'confirm-1');await repo.deleteItem(confirmed.state.items[0].id,1,'delete-item');
  const replay=await repo.confirm(doc.id,selected,doc.revision,'confirm-1');assert.equal(replay.state.items.length,0);assert.deepEqual(replay.itemIds,[]);
  const latest=(await ready(repo)).documents[0];const extracted=await repo.reextract(doc.id,{},latest.revision,'extract-1');const candidate=extracted.state.documents[0].extraction.candidates[0];await assert.rejects(repo.confirm(doc.id,[selection(candidate)],extracted.state.documents[0].revision,'confirm-again'),code('ALREADY_CONFIRMED'));
});

test('reset clears private state, keeps physical media cleanup durable, and requires explicit confirmation',async()=>{
  const {repo,store}=setup();await repo.importDocument(input(),'import-1');await repo.createManual(value(),'manual-1');await assert.rejects(repo.reset({confirmed:false} as any),code('CONFIRM_RESET'));
  const reset=await repo.reset({confirmed:true});assert.equal(reset.state.items.length,0);assert.equal(reset.state.documents.length,0);assert.deepEqual(reset.state.pendingMediaDeletion,['private-media-1']);assert.equal(reset.state.settings.offlineOnly,true);
  store.values.set(PARENT_STORAGE_KEY,'{corrupt');const explicit=await repo.reset({confirmed:true});assert.equal(explicit.state.items.length,0);assert.equal((await repo.load()).status,'ready');
});

test('calendar plan enforces consent, offline mode, selected target and exact item revision',async()=>{
  const {repo}=setup();const item=(await repo.createManual(value(),'manual-1')).state.items[0];const request=plan([item.id],{[item.id]:1});
  await assert.rejects(repo.planCalendarBatch(request,'plan-0'),code('CALENDAR_CONSENT'));await repo.setCalendarSettings(target,true,true);await assert.rejects(repo.planCalendarBatch(request,'plan-1'),code('CALENDAR_CONSENT'));await repo.setCalendarSettings(target,true,false);
  await assert.rejects(repo.planCalendarBatch({...request,target:{...target,signature:'changed'}},'plan-2'),code('CALENDAR_TARGET_CHANGED'));
  await repo.updateItem(item.id,value('新しい説明会'),1,'update-1');await assert.rejects(repo.planCalendarBatch(request,'plan-3'),code('REVISION_CONFLICT'));assert.equal((await ready(repo)).batches.length,0);
});

test('calendar batch is persisted before effects; save failure cannot authorize sending',async()=>{
  const {repo,store}=setup();const item=await manualAndSettings(repo);let externalCalls=0;store.failWrite=true;
  await assert.rejects((async()=>{await repo.planCalendarBatch(plan([item.id],{[item.id]:1}),'batch-1');externalCalls++;})(),code('SAVE_FAILED'));assert.equal(externalCalls,0);store.failWrite=false;assert.equal((await ready(repo)).batches.length,0);
  const pending=await repo.planCalendarBatch(plan([item.id],{[item.id]:1}),'batch-1');const op=pending.state.batches[0].operations[0];assert.equal(op.status,'pending');assert.equal(pending.state.items[0].calendar.status,'unknown');assert.equal(op.marker,item.calendar.marker);assert.ok(!('notes'in op.payload!));assert.ok(!('location'in op.payload!));
  await assert.rejects(repo.planCalendarBatch(plan([item.id],{[item.id]:1}),'batch-1'),code('CALENDAR_ALREADY_PLANNED'));assert.equal((await ready(repo)).batches.length,1);
});

test('unknown results survive restart and block blind retry, edit and delete until explicit reconciliation',async()=>{
  const {repo,store,runtime}=setup();const item=await manualAndSettings(repo);const planned=await repo.planCalendarBatch(plan([item.id],{[item.id]:1}),'batch-1'),op=planned.state.batches[0].operations[0];const restarted=createParentRepository(store,runtime);
  await assert.rejects(restarted.planCalendarBatch(plan([item.id],{[item.id]:1}),'batch-retry'),code('CALENDAR_UNKNOWN'));
  await assert.rejects(restarted.updateItem(item.id,value('変更'),1,'edit-1'),code('CALENDAR_PENDING'));await assert.rejects(restarted.deleteItem(item.id,1,'delete-1'),code('CALENDAR_PENDING'));
  await assert.rejects(restarted.reconcileCalendar(item.id,{status:'missing',confirmed:false} as any),code('RECONCILE_CONFIRMATION'));
  const reconciled=await restarted.reconcileCalendar(item.id,{status:'registered',eventId:'event-1',signature:'event-signature',confirmed:true});assert.equal(reconciled.state.items[0].calendar.status,'registered');assert.equal(reconciled.state.batches[0].operations[0].status,'unknown');
  await assert.rejects(restarted.settleCalendarOperation(planned.batchId!,op.id,{status:'registered',eventId:'late-different',signature:'late-signature'}),code('OUTCOME_CONFLICT'));
  await assert.rejects(restarted.planCalendarBatch(plan([item.id],{[item.id]:1}),'batch-duplicate'),code('CALENDAR_ALREADY_REGISTERED'));
});

test('definite failure is retryable with stable marker, whereas post-response save failure stays unknown',async()=>{
  const {repo,store}=setup();const item=await manualAndSettings(repo);const p1=await repo.planCalendarBatch(plan([item.id],{[item.id]:1}),'batch-1');let op=p1.state.batches[0].operations[0];await repo.settleCalendarOperation(p1.batchId!,op.id,{status:'failed',errorCode:'PERMISSION_DENIED'});
  const p2=await repo.planCalendarBatch(plan([item.id],{[item.id]:1}),'batch-2');op=p2.state.batches[1].operations[0];assert.equal(op.marker,item.calendar.marker);
  store.failWrite=true;await assert.rejects(repo.settleCalendarOperation(p2.batchId!,op.id,{status:'registered',eventId:'event-1',signature:'sig-1'}),code('SAVE_FAILED'));store.failWrite=false;assert.equal((await ready(repo)).items[0].calendar.status,'unknown');await assert.rejects(repo.planCalendarBatch(plan([item.id],{[item.id]:1}),'batch-3'),code('CALENDAR_UNKNOWN'));
  const settled=await repo.settleCalendarOperation(p2.batchId!,op.id,{status:'registered',eventId:'event-1',signature:'sig-1'});assert.equal(settled.state.items[0].calendar.status,'registered');const replay=await repo.settleCalendarOperation(p2.batchId!,op.id,{status:'registered',eventId:'event-1',signature:'sig-1'});assert.equal(replay.state.revision,settled.state.revision);
});

test('updates and deletes require explicit external confirmation and retain native signatures',async()=>{
  const {repo}=setup();const item=await manualAndSettings(repo);const created=await repo.planCalendarBatch(plan([item.id],{[item.id]:1}),'create-1'),createOp=created.state.batches[0].operations[0];await repo.settleCalendarOperation(created.batchId!,createOp.id,{status:'registered',eventId:'event-1',signature:'sig-1'});
  const edited=await repo.updateItem(item.id,value('訂正した説明会'),1,'edit-1');assert.equal(edited.state.items[0].calendar.signature,'sig-1');assert.equal(edited.state.batches.length,1);
  const updatePlan=plan([item.id],{[item.id]:2},{action:'update'});await assert.rejects(repo.planCalendarBatch(updatePlan,'update-1'),code('EXTERNAL_CONFIRMATION'));
  const updated=await repo.planCalendarBatch({...updatePlan,confirmedExternalChange:true},'update-1');const updateOp=updated.state.batches[1].operations[0];assert.equal(updateOp.expectedSignature,'sig-1');assert.equal(updateOp.payload?.title,'訂正した説明会');await repo.settleCalendarOperation(updated.batchId!,updateOp.id,{status:'registered',eventId:'event-1',signature:'sig-2'});
  const deleted=await repo.planCalendarBatch(plan([item.id],{[item.id]:2},{action:'delete',confirmedExternalChange:true}),'delete-external');const deleteOp=deleted.state.batches[2].operations[0];assert.equal(deleteOp.payload,null);assert.equal(deleteOp.expectedSignature,'sig-2');const result=await repo.settleCalendarOperation(deleted.batchId!,deleteOp.id,{status:'deleted'});assert.equal(result.state.items.length,1);assert.equal(result.state.items[0].calendar.status,'not_registered');assert.equal(result.state.items[0].value.title,'訂正した説明会');
});

test('duplicate candidate content and same-batch duplicates require review; deleting local item leaves external untouched',async()=>{
  const {repo}=setup();const first=await manualAndSettings(repo);const second=(await repo.createManual(value(),'manual-2')).state.items[1];
  await assert.rejects(repo.planCalendarBatch(plan([first.id,second.id],{[first.id]:1,[second.id]:1}),'duplicates'),code('DUPLICATE_CANDIDATE'));
  const batch=await repo.planCalendarBatch(plan([first.id],{[first.id]:1}),'batch-1');await repo.settleCalendarOperation(batch.batchId!,batch.state.batches[0].operations[0].id,{status:'registered',eventId:'event-1',signature:'sig'});
  await assert.rejects(repo.planCalendarBatch(plan([second.id],{[second.id]:1}),'batch-2'),code('DUPLICATE_CANDIDATE'));
  const deleted=await repo.deleteItem(first.id,1,'delete-local');assert.equal(deleted.state.items.length,1);assert.equal(deleted.state.batches.length,0);assert.equal(deleted.state.items[0].calendar.status,'not_registered');
});

test('reconciliation cannot silently replace the known event or rebaseline externally changed signature',async()=>{
  const {repo}=setup();const item=await manualAndSettings(repo);const create=await repo.planCalendarBatch(plan([item.id],{[item.id]:1}),'create-1');await repo.settleCalendarOperation(create.batchId!,create.state.batches[0].operations[0].id,{status:'registered',eventId:'known-event',signature:'known-signature'});
  await repo.planCalendarBatch(plan([item.id],{[item.id]:1},{action:'update',confirmedExternalChange:true}),'update-1');
  await assert.rejects(repo.reconcileCalendar(item.id,{status:'registered',eventId:'another-event',signature:'known-signature',confirmed:true}),code('CALENDAR_MAPPING'));
  await assert.rejects(repo.reconcileCalendar(item.id,{status:'registered',eventId:'known-event',signature:'external-change',confirmed:true}),code('CALENDAR_EXTERNAL_CHANGED'));
  assert.equal((await ready(repo)).items[0].calendar.signature,'known-signature');
  const reviewed=await repo.reconcileCalendar(item.id,{status:'registered',eventId:'known-event',signature:'external-change',confirmed:true,reviewedExternalChange:true});assert.equal(reviewed.state.items[0].calendar.signature,'external-change');
});

test('external form/ICS handoff persists unknown before opening, and never claims a saved destination',async()=>{
  const {repo,store,runtime}=setup();const item=(await repo.createManual(value(),'manual-1')).state.items[0];
  await assert.rejects(repo.recordCalendarHandOff(item.id,1,'handoff-1'),code('CALENDAR_CONSENT'));await repo.setCalendarSettings(null,true,false);
  await assert.rejects(repo.recordCalendarHandOff(item.id,2,'stale-handoff'),code('REVISION_CONFLICT'));
  const result=await repo.recordCalendarHandOff(item.id,1,'handoff-1');assert.equal(result.state.items[0].calendar.status,'unknown');assert.equal(result.state.items[0].calendar.target,null);assert.equal(result.state.items[0].calendar.lastOperationId,null);
  const restarted=createParentRepository(store,runtime);assert.equal((await ready(restarted)).items[0].calendar.status,'unknown');
  await assert.rejects(restarted.recordCalendarHandOff(item.id,1,'handoff-1'),code('CALENDAR_ALREADY_PLANNED'));await assert.rejects(restarted.recordCalendarHandOff(item.id,1,'handoff-2'),code('CALENDAR_UNKNOWN'));
  await assert.rejects(restarted.reconcileCalendar(item.id,{status:'registered',confirmed:true,eventId:'guess',signature:'guess'}),code('EXTERNAL_RESULT_UNVERIFIED'));
  await restarted.reconcileCalendar(item.id,{status:'missing',confirmed:true});const retried=await restarted.recordCalendarHandOff(item.id,1,'handoff-2');assert.equal(retried.state.items[0].calendar.status,'unknown');
});

test('handoff storage failure cannot authorize a native action and ambiguous commit blocks repetition',async()=>{
  const {repo,store}=setup();const item=await manualAndSettings(repo);let effects=0;store.failWrite=true;await assert.rejects((async()=>{await repo.recordCalendarHandOff(item.id,1,'handoff-1');effects++;})(),code('SAVE_FAILED'));assert.equal(effects,0);store.failWrite=false;assert.equal((await ready(repo)).items[0].calendar.status,'not_registered');
  store.throwAfterWrite=true;await assert.rejects(repo.recordCalendarHandOff(item.id,1,'handoff-1'),code('SAVE_FAILED'));store.throwAfterWrite=false;assert.equal((await ready(repo)).items[0].calendar.status,'unknown');await assert.rejects(repo.recordCalendarHandOff(item.id,1,'handoff-2'),code('CALENDAR_UNKNOWN'));
});

test('handoff rejects registered events and a currently pending native batch',async()=>{
  const {repo}=setup();const item=await manualAndSettings(repo);const batch=await repo.planCalendarBatch(plan([item.id],{[item.id]:1}),'batch-1');await assert.rejects(repo.recordCalendarHandOff(item.id,1,'handoff-pending'),code('CALENDAR_UNKNOWN'));await repo.settleCalendarOperation(batch.batchId!,batch.state.batches[0].operations[0].id,{status:'registered',eventId:'known',signature:'signature'});await assert.rejects(repo.recordCalendarHandOff(item.id,1,'handoff-existing'),code('CALENDAR_ALREADY_REGISTERED'));
});

test('consent can be revoked while operations are pending; destination switch remains blocked and history stays intact',async()=>{
  const {repo}=setup();const item=await manualAndSettings(repo);const batch=await repo.planCalendarBatch(plan([item.id],{[item.id]:1}),'batch-1');
  await assert.rejects(repo.setCalendarSettings({...target,id:'other-family'},true,false),code('CALENDAR_PENDING'));
  const stopped=await repo.setCalendarSettings(target,false,true);assert.equal(stopped.state.settings.calendarConsent,false);assert.equal(stopped.state.batches[0].operations[0].target.id,target.id);
  const disconnected=await repo.setCalendarSettings(null,false,true);assert.equal(disconnected.state.settings.calendarTarget,null);assert.equal(disconnected.state.batches[0].operations[0].status,'pending');
  await assert.rejects(repo.planCalendarBatch(plan([item.id],{[item.id]:1}),'blocked-new'),code('CALENDAR_CONSENT'));
  const settled=await repo.settleCalendarOperation(batch.batchId!,batch.state.batches[0].operations[0].id,{status:'registered',eventId:'in-flight-completed',signature:'signature'});assert.equal(settled.state.items[0].calendar.status,'registered');assert.equal(settled.state.settings.calendarConsent,false);
});

test('UTF-8 eight-MiB storage cap reports a clear error before writing and preserves previous data',async()=>{
  const {repo,store}=setup();await repo.createManual({...value(),notes:'文'.repeat(4000)},'manual-1');const seed=JSON.parse(store.values.get(PARENT_STORAGE_KEY)!);const template=seed.items[0];
  const row=(i:number)=>({...template,id:`size-${String(i).padStart(4,'0')}`,calendar:{...template.calendar,marker:`marker-${String(i).padStart(4,'0')}`}});
  seed.items=[];const fixed=Buffer.byteLength(JSON.stringify(seed),'utf8'),rowBytes=Buffer.byteLength(JSON.stringify(row(0)),'utf8')+1,count=Math.floor((8*1024*1024-fixed-20_000)/rowBytes);seed.items=Array.from({length:count},(_,i)=>row(i));const raw=JSON.stringify(seed);assert.ok(raw.length<8*1024*1024);assert.ok(Buffer.byteLength(raw,'utf8')<8*1024*1024);store.values.set(PARENT_STORAGE_KEY,raw);
  const writes=store.writes;const large={...value(),notes:'文'.repeat(4000),conditions:Array.from({length:20},()=> '条件'.repeat(1000))};await assert.rejects(repo.createManual(large,'over-size'),code('STORAGE_LIMIT'));assert.equal(store.writes,writes);assert.equal(store.values.get(PARENT_STORAGE_KEY),raw);
  store.values.set(PARENT_STORAGE_KEY,'文'.repeat(Math.floor(8*1024*1024/3)+1));assert.equal((await repo.load()).status,'corrupt');
});

test('invalid native payload is rejected before a pending batch or handoff is persisted',async()=>{
  const {repo}=setup();const item=(await repo.createManual({...value(),notes:'補'.repeat(1001)},'manual-1')).state.items[0];await repo.setCalendarSettings(target,true,false);
  await assert.rejects(repo.planCalendarBatch(plan([item.id],{[item.id]:1},{includeNotes:true}),'bad-notes'),code('CALENDAR_PAYLOAD_INVALID'));assert.equal((await ready(repo)).batches.length,0);assert.equal((await ready(repo)).items[0].calendar.status,'not_registered');
  const changed=await repo.updateItem(item.id,{...item.value,date:'1999-01-01'},1,'old-date');await assert.rejects(repo.recordCalendarHandOff(item.id,changed.state.items[0].revision,'bad-handoff'),code('CALENDAR_PAYLOAD_INVALID'));assert.equal((await ready(repo)).items[0].calendar.status,'not_registered');
});
