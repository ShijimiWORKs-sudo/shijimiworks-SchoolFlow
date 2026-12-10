import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {createDemoRepository,DEMO_STORAGE_KEY,type DemoRuntime,type DemoSample,type StringStore} from '../../apps/mobile/src/demo';
import {suggestedAction} from '../../packages/domain/actions';
import {createIcs,foldLine} from '../../packages/domain/calendar';

class MemoryStore implements StringStore {
  values=new Map<string,string>();writes=0;failWrite=false;failRead=false;throwAfterWrite=false;
  async getItem(key:string){if(this.failRead)throw new Error('device read failure');return this.values.get(key)??null;}
  async setItem(key:string,value:string){if(this.failWrite)throw new Error('device write failure');this.writes++;this.values.set(key,value);if(this.throwAfterWrite)throw new Error('response interrupted after commit');}
  async removeItem(key:string){this.values.delete(key);}
}
function setup(store=new MemoryStore()){
  let id=0;const runtime:DemoRuntime={id:()=>`demo-${++id}`,now:()=> '2026-12-10T03:00:00.000Z'};
  return{store,runtime,repo:createDemoRepository(store,runtime)};
}
const manual=(title='テスト用手入力')=>({...suggestedAction({type:'task',title,date_mode:'date',due_date:'2027-04-15'}),scope:'household'});
const fixture=JSON.parse(await fs.readFile(new URL('../fixtures/fixture-manifest.json',import.meta.url),'utf8'));
function sample():DemoSample {
  const source=fixture.files.find((entry:{name:string})=>entry.name==='synthetic-notice.pdf');
  return{id:'notice-pdf',title:'合成PDF',format:'PDF',pages:source.pages.map((page:any)=>({pageNumber:page.source_page_number,evidenceText:page.text,candidates:page.candidate?[{...page.candidate,id:`sample-${page.source_page_number}`,evidence:[{page_number:page.source_page_number,field:'due_date',excerpt:page.text,block_keys:[]}],issues:(page.candidate.inference_flags??[]).map((flag:string)=>({code:flag.toUpperCase(),message:'原文を確認してください',severity:'warning'})),evidence_verified:true}]:[]}))};
}
async function ready(repo:ReturnType<typeof createDemoRepository>){const result=await repo.load();assert.equal(result.status,'ready');if(result.status!=='ready')throw new Error('load');return result.state;}

test('bundled fixture evidence, private draft correction, selected-only confirmation and durable reload',async()=>{
  const {repo,store,runtime}=setup();assert.deepEqual((await ready(repo)).items,[]);assert.equal(store.writes,0);
  const imported=await repo.importSample(sample(),'import-1');const doc=imported.state.documents[0];assert.equal(doc.pages.length,3);assert.equal(doc.candidates.length,2);
  const first=doc.candidates[0],second=doc.candidates[1];const original=JSON.stringify(first.original);
  const corrected={...first.original,title:'訂正した提出',scope:'household',due_date:'2027-04-14',acknowledgements:{inferred_date:true}};
  const draft=await repo.updateCandidate(doc.id,first.id,corrected,first.version,'edit-1');
  assert.equal(JSON.stringify(draft.state.documents[0].candidates[0].original),original);
  assert.equal(draft.state.items.length,0);assert.equal(draft.state.documents[0].candidates[0].edited?.title,corrected.title);
  const candidate=draft.state.documents[0].candidates[0];
  const confirmed=await repo.confirm(doc.id,[{candidateId:first.id,version:candidate.version,value:corrected}],draft.state.documents[0].version,'confirm-1');
  assert.equal(confirmed.state.items.length,1);assert.equal(confirmed.state.items[0].value.due_date,'2027-04-14');
  assert.equal(confirmed.state.items[0].evidence[0].page_number,1);assert.equal(confirmed.state.items[0].evidence[0].excerpt,sample().pages[0].evidenceText);
  assert.equal(confirmed.state.documents[0].candidates.find(entry=>entry.id===second.id)?.confirmedItemId,null);
  const reopened=createDemoRepository(store,runtime);assert.deepEqual(await ready(reopened),confirmed.state);
});

test('double operations are serialized and exact receipts replay without duplicate items',async()=>{
  const {repo,store,runtime}=setup(),other=createDemoRepository(store,runtime);
  const [first,repeated]=await Promise.all([repo.createManual(manual(),'manual-1'),other.createManual(manual(),'manual-1')]);
  assert.deepEqual(first.itemIds,repeated.itemIds);assert.equal((await ready(repo)).items.length,1);
  await assert.rejects(repo.createManual(manual('別内容'),'manual-1'),error=>error instanceof Error&&error.message.includes('同じ操作'));
  const imported=await repo.importSample(sample(),'import-1'),doc=imported.state.documents[0],candidate=doc.candidates[0];
  const selection={candidateId:candidate.id,version:candidate.version,value:{...candidate.original,scope:'household',acknowledgements:{inferred_date:true}}};
  const results=await Promise.allSettled([repo.confirm(doc.id,[selection],doc.version,'confirm-a'),repo.confirm(doc.id,[selection],doc.version,'confirm-b')]);
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1);assert.equal((await ready(repo)).items.length,2);
});

test('confirmation validates all candidates atomically and hard date issues require a correction',async()=>{
  const {repo,store}=setup(),fixture=sample();
  fixture.pages[0].candidates[0].issues.push({code:'WEEKDAY_MISMATCH',message:'曜日が一致しません',severity:'error'});
  const imported=await repo.importSample(fixture,'import-1'),doc=imported.state.documents[0],candidate=doc.candidates[0];
  const value={...candidate.original,scope:'household',acknowledgements:{inferred_date:true}};
  await assert.rejects(repo.confirm(doc.id,[{candidateId:candidate.id,version:1,value}],doc.version,'bad-date'),/日付/);
  await assert.rejects(repo.createManual({...manual(),due_date:'2027-02-30'},'impossible'),/日付/);
  const old=store.values.get(DEMO_STORAGE_KEY);
  await assert.rejects(repo.confirm(doc.id,[{candidateId:candidate.id,version:1,value:{...value,due_date:'2027-04-14'}},{candidateId:'missing',version:1,value:manual()}],doc.version,'partial'),/候補/);
  assert.equal(store.values.get(DEMO_STORAGE_KEY),old);
  const result=await repo.confirm(doc.id,[{candidateId:candidate.id,version:1,value:{...value,due_date:'2027-04-14'}}],doc.version,'valid');
  assert.equal(result.state.items.length,1);
  const unknownImport=await repo.importSample(fixture,'import-unknown'),unknownDoc=unknownImport.state.documents.at(-1)!;
  const unknownCandidate=unknownDoc.candidates[0];
  const unknown=await repo.confirm(unknownDoc.id,[{candidateId:unknownCandidate.id,version:1,value:{...unknownCandidate.original,scope:'household',date_mode:'unknown',due_date:null,acknowledgements:{date_unknown:true}}}],unknownDoc.version,'confirm-unknown');
  assert.equal(unknown.state.items.at(-1)!.value.date_mode,'unknown');
  const missingEnd=sample();missingEnd.pages[0].candidates=[{...missingEnd.pages[0].candidates[0],type:'event',date_mode:'datetime',due_date:null,start_at:'2027-04-13T09:00:00+09:00',end_at:null,inference_flags:['end_missing'],issues:[{code:'END_MISSING',message:'終了未定',severity:'warning'}]}];
  const endImport=await repo.importSample(missingEnd,'import-missing-end'),endDoc=endImport.state.documents.at(-1)!,endCandidate=endDoc.candidates[0];
  const undated=await repo.confirm(endDoc.id,[{candidateId:endCandidate.id,version:1,value:{...endCandidate.original,scope:'household',date_mode:'unknown',start_at:null,acknowledgements:{date_unknown:true}}}],endDoc.version,'confirm-missing-end');
  assert.equal(undated.state.items.at(-1)!.value.date_mode,'unknown');
  const correctedMaterial=sample();correctedMaterial.pages[0].candidates=[{...correctedMaterial.pages[0].candidates[0],type:'material',required_on:'2027-04-13',prepare_on:'2027-04-14',due_date:'2027-04-14',inference_flags:['prepare_after_required'],issues:[{code:'PREPARE_AFTER_REQUIRED',message:'準備日が必要日より後',severity:'warning'}]}];
  const materialImport=await repo.importSample(correctedMaterial,'import-material'),materialDoc=materialImport.state.documents.at(-1)!,materialCandidate=materialDoc.candidates[0];
  const material=await repo.confirm(materialDoc.id,[{candidateId:materialCandidate.id,version:1,value:{...materialCandidate.original,scope:'household',prepare_on:'2027-04-12',due_date:'2027-04-12',acknowledgements:{}}}],materialDoc.version,'confirm-material');
  assert.equal(material.state.items.at(-1)!.value.prepare_on,'2027-04-12');
  const wrongPayment=sample();wrongPayment.pages[0].candidates=[{...wrongPayment.pages[0].candidates[0],type:'payment',amount_basis:'unknown',inference_flags:['amount_unknown'],issues:[{code:'AMOUNT_UNKNOWN',message:'金額不明',severity:'warning'}]}];
  const paymentImport=await repo.importSample(wrongPayment,'import-payment'),paymentDoc=paymentImport.state.documents.at(-1)!,paymentCandidate=paymentDoc.candidates[0];
  const task=await repo.confirm(paymentDoc.id,[{candidateId:paymentCandidate.id,version:1,value:{...manual(),acknowledgements:{}}}],paymentDoc.version,'confirm-task');
  assert.equal(task.state.items.at(-1)!.value.type,'task');
  await assert.rejects(repo.createManual({...manual(),date_mode:'datetime',due_time:null},'missing-time'),/期限時刻/);
  await assert.rejects(repo.createManual({...manual(),type:'event',date_mode:'datetime',due_date:null,start_at:'2027-04-13T24:00:00+09:00'},'invalid-hour'),/日時/);
});

test('write failure does not claim success and retry preserves the same operation',async()=>{
  const {repo,store}=setup();await repo.createManual(manual('先の項目'),'manual-1');const old=store.values.get(DEMO_STORAGE_KEY);
  store.failWrite=true;await assert.rejects(repo.createManual(manual('次の項目'),'manual-2'),/保存できません/);assert.equal(store.values.get(DEMO_STORAGE_KEY),old);
  store.failWrite=false;const result=await repo.createManual(manual('次の項目'),'manual-2');assert.equal(result.state.items.length,2);
  store.throwAfterWrite=true;await assert.rejects(repo.createManual(manual('保存応答が途切れた項目'),'manual-3'),/保存できません/);
  store.throwAfterWrite=false;const replay=await repo.createManual(manual('保存応答が途切れた項目'),'manual-3');assert.equal(replay.state.items.length,3);
});

test('original deletion retains only confirmed evidence; item deletion and reset cannot resurrect data',async()=>{
  const {repo,store}=setup();store.values.set('unrelated-app-key','keep');
  const imported=await repo.importSample(sample(),'import-1'),doc=imported.state.documents[0],candidate=doc.candidates[0];
  const selection={candidateId:candidate.id,version:1,value:{...candidate.original,scope:'household',acknowledgements:{inferred_date:true}}};
  const confirmed=await repo.confirm(doc.id,[selection],doc.version,'confirm-1');
  const removed=await repo.deleteDocument(doc.id,'original','delete-original');
  assert.equal(removed.state.items.length,1);assert.equal(removed.state.items[0].originalState,'deleted');assert.equal(removed.state.items[0].evidence.length,1);
  assert.deepEqual(removed.state.documents[0].pages,[]);assert.deepEqual(removed.state.documents[0].candidates,[]);
  await assert.rejects(repo.confirm(doc.id,[selection],doc.version,'confirm-1'));assert.equal((await ready(repo)).items.length,1);
  await repo.deleteItem(confirmed.itemIds![0],'delete-item');assert.equal((await ready(repo)).items.length,0);
  const manualItem=await repo.createManual(manual('削除される固有のテスト値'),'manual-1');await repo.deleteItem(manualItem.itemIds![0],'delete-manual');
  assert(!store.values.get(DEMO_STORAGE_KEY)!.includes('削除される固有のテスト値'));
  await assert.rejects(repo.createManual(manual('削除される固有のテスト値'),'manual-1'));
  await assert.rejects(repo.reset({confirmed:false} as any),/確認/);await repo.reset({confirmed:true});
  assert.equal((await ready(repo)).documents.length,0);assert.equal((await ready(repo)).items.length,0);assert.equal(store.values.get('unrelated-app-key'),'keep');
});

test('corrupt, unavailable and future storage stay untouched until explicit initialization',async()=>{
  const {repo,store}=setup();store.values.set(DEMO_STORAGE_KEY,'{broken');
  assert.equal((await repo.load()).status,'corrupt');assert.equal(store.values.get(DEMO_STORAGE_KEY),'{broken');assert.equal(store.writes,0);
  await assert.rejects(repo.createManual(manual(),'manual-1'));
  store.values.set(DEMO_STORAGE_KEY,JSON.stringify({schemaVersion:99}));assert.equal((await repo.load()).status,'unsupported');assert.equal(store.writes,0);
  store.failRead=true;assert.equal((await repo.load()).status,'unavailable');store.failRead=false;
  await repo.reset({confirmed:true});assert.equal((await ready(repo)).schemaVersion,2);
  const malformed=await ready(repo);malformed.documents=[null] as any;store.values.set(DEMO_STORAGE_KEY,JSON.stringify(malformed));assert.equal((await repo.load()).status,'corrupt');
});

test('version 1 migrates once with stable calendar UID; failed migration retains original bytes',async()=>{
  const {repo,store,runtime}=setup();await repo.createManual(manual(),'manual-1');
  const state=await ready(repo);const old={...state,schemaVersion:1,receipts:undefined,items:state.items.map(({calendarUid:_,...item})=>item)};
  const bytes=JSON.stringify(old);store.values.set(DEMO_STORAGE_KEY,bytes);store.failWrite=true;
  assert.equal((await repo.load()).status,'unavailable');assert.equal(store.values.get(DEMO_STORAGE_KEY),bytes);
  store.failWrite=false;const loaded=await repo.load();assert.equal(loaded.status,'ready');if(loaded.status!=='ready')throw new Error('migration');
  assert.equal(loaded.migrated,true);assert.equal(loaded.state.items[0].calendarUid,`${loaded.state.items[0].id}@schoolflow-mobile-demo`);
  assert.equal((await createDemoRepository(store,runtime).load() as {migrated:boolean}).migrated,false);
});

test('ICS uses confirmed items, stable UID and UTF-8 folding without Node Buffer',async()=>{
  const {repo}=setup(),result=await repo.createManual(manual('共有用,日本語😀'),'manual-1');
  const options={presentation:'original' as const,confirmed_end_date:null,confirmed_end_at:null,title:'共有用,日本語😀',notes:'日本語😀'.repeat(80)};
  const first=await repo.exportIcs(result.itemIds![0],options),second=await repo.exportIcs(result.itemIds![0],options);
  assert.equal(first.icsText,second.icsText);assert.match(first.warning,/保存は確認できません/);assert.match(first.icsText,/DTSTART;VALUE=DATE:20270415/);
  for(const line of first.icsText.split('\r\n'))assert(Buffer.byteLength(line)<=75);
  const nodeBuffer=globalThis.Buffer;let folded='',ics='';
  try{
    (globalThis as any).Buffer=undefined;
    folded=foldLine('aé日😀'.repeat(40));
    ics=createIcs({...manual(),id:'demo',version:1},'demo@schoolflow',options,new Date('2026-12-10T00:00:00Z'));
  }finally{globalThis.Buffer=nodeBuffer;}
  assert.equal(folded.replace(/\r\n /g,''),'aé日😀'.repeat(40));assert.match(ics,/BEGIN:VCALENDAR/);
  const event=await repo.createManual({...manual(),type:'event',date_mode:'datetime',due_date:null,start_at:'2027-02-28T09:00:00+09:00',end_at:null},'event');
  for(const confirmed_end_at of ['2027-02-30T10:00:00+09:00','2027-03-01T24:00:00+09:00','2027-03-01 10:00'])await assert.rejects(repo.exportIcs(event.itemIds![0],{...options,confirmed_end_at}),/終了日時/);
  const timed=await repo.exportIcs(event.itemIds![0],{...options,confirmed_end_at:'2027-02-28T10:00:00+09:00'});assert.match(timed.icsText,/DTEND:20270228T010000Z/);
  await repo.deleteItem(result.itemIds![0],'delete');await assert.rejects(repo.exportIcs(result.itemIds![0],options));
});

test('demo operations require no network and import only native-safe domain modules',async()=>{
  const paths=['apps/mobile/src/demo/index.ts','apps/mobile/src/demo/types.ts','packages/domain/actions.ts','packages/domain/calendar.ts','packages/domain/errors.ts'];
  for(const file of paths){const source=await fs.readFile(file,'utf8');assert(!/from\s+['"](?:node:|pg|sharp)|fetch\s*\(|process\.env|domain\/config/.test(source),file);}
  const originalFetch=globalThis.fetch;let calls=0;
  try{globalThis.fetch=async()=>{calls++;throw new Error('network disabled');};const {repo}=setup();await repo.importSample(sample(),'sample');await repo.createManual(manual(),'manual');await repo.load();await repo.reset({confirmed:true});}
  finally{globalThis.fetch=originalFetch;}
  assert.equal(calls,0);
});

test('corrupt candidate and receipt fields are preserved and rejected before rendering',async()=>{
  const {repo,store}=setup();await repo.importSample(sample(),'import');
  const baseline=store.values.get(DEMO_STORAGE_KEY)!;
  const cases=[
    (state:any)=>{state.documents[0].candidates[0].original.title={broken:true};},
    (state:any)=>{state.documents[0].candidates[0].original.inference_flags={broken:true};},
    (state:any)=>{state.receipts[0].itemIds={broken:true};},
    (state:any)=>{state.receipts.push({...state.receipts[0]});},
  ];
  for(const damage of cases){const state=JSON.parse(baseline);damage(state);const raw=JSON.stringify(state);store.values.set(DEMO_STORAGE_KEY,raw);assert.equal((await repo.load()).status,'corrupt');assert.equal(store.values.get(DEMO_STORAGE_KEY),raw);}
});

test('receipt quota blocks creation but permits deletion without dropping replay fences',async()=>{
  const {repo,store}=setup();const made=await repo.createManual(manual(),'first');
  const state=JSON.parse(store.values.get(DEMO_STORAGE_KEY)!);
  while(state.receipts.length<1000)state.receipts.push({operationId:`filler-${state.receipts.length}`,request:'{}'});
  store.values.set(DEMO_STORAGE_KEY,JSON.stringify(state));
  await assert.rejects(repo.createManual(manual('blocked'),'overflow'),/上限/);
  await repo.deleteItem(made.itemIds![0],'remove-at-limit');
  assert.equal((await ready(repo)).items.length,0);
  assert.equal((await ready(repo)).receipts.length,1000);
  await assert.rejects(repo.createManual(manual(),'first'),/同じ操作/);
  await repo.deleteItem(made.itemIds![0],'remove-at-limit');
  await repo.reset({confirmed:true});assert.equal((await ready(repo)).receipts.length,0);
});

test('confirmation retains the corrected candidate while preserving original evidence',async()=>{
  const {repo}=setup();const imported=await repo.importSample(sample(),'import');const doc=imported.state.documents[0],candidate=doc.candidates[0];
  const corrected={...candidate.original,title:'確定した訂正版',scope:'household',acknowledgements:{inferred_date:true}};
  const result=await repo.confirm(doc.id,[{candidateId:candidate.id,version:1,value:corrected}],doc.version,'confirm');
  assert.equal(result.state.documents[0].candidates[0].edited?.title,corrected.title);
  assert.equal(result.state.documents[0].candidates[0].original.title,candidate.original.title);
});
