import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runExtraction } from '../../services/worker/src/runner.js';
import { dispatchOutbox } from '../../services/worker/src/queue.js';
import { runMaintenance } from '../../services/worker/src/maintenance.js';
import { ProcessingError, readExtractionSchema, type OcrPage, type ExtractionResult } from '../../services/worker/src/extraction.js';
import type { AnalysisAdapter, ProviderUsage } from '../../services/worker/src/adapters.js';
import type { WorkerRepository, JobLease, StoredPage, OutboxEvent, DeletionTask } from '../../services/worker/src/repository.js';
import type { PrivateStorage } from '../../services/api/src/storage.js';

const schema=await readExtractionSchema();
const example=JSON.parse(await readFile('packages/contracts/design/contracts/examples.json','utf8')).valid_extraction;
class FakeRepository implements WorkerRepository {
  lease:JobLease={id:randomUUID(),document_id:randomUUID(),generation:1,lease_token:randomUUID(),attempt_count:0,attempt_deadline_at:new Date(Date.now()+120_000).toISOString(),document:{id:randomUUID(),upload_manifest:[],selected_pages:[],raw_purged_at:new Date().toISOString()},pages:[{page_number:1,source_page_number:1,object_key:'test',media_type:'image/png',width_px:10,height_px:10,rotation:0}]};
  claimed=false;valid=true;budgetEnabled=true;checks=0;starts=0;finished:ExtractionResult|undefined;failure:{code:string;retryable:boolean}|undefined;costs:ProviderUsage[]=[];events:OutboxEvent[]=[];acks:boolean[]=[];deletionTasks:DeletionTask[]=[];purged=0;
  async claim(){if(this.claimed)return null;this.claimed=true;return this.lease;}
  async validate(){this.checks++;if(!this.valid)throw new Error('SF_STALE_LEASE');return this.lease;}
  async validateSend(){await this.validate();if(!this.budgetEnabled)throw new Error('SF_BUDGET_STOP');return this.lease;}
  async normalized(_l:JobLease,pages:StoredPage[]){this.lease.pages=pages;return this.lease;}
  async rawPurged(){}
  async start(){this.starts++;return{attempt_count:1};}
  async settle(_l:JobLease,_attempt:number,usage:ProviderUsage){this.costs.push(usage);}
  async finish(_l:JobLease,result:ExtractionResult){await this.validate();this.finished=result;}
  async fail(_l:JobLease,code:string,retryable:boolean){this.failure={code,retryable};}
  async claimOutbox(){return this.events;}
  async ackOutbox(_event:OutboxEvent,delivered:boolean){this.acks.push(delivered);}
  async maintenance(){}
  async deletions(){return this.deletionTasks;}
  async purge(){this.purged++;}
  async deleteLocalAuthUser(){}
}
const storage:PrivateStorage={async put(){throw new Error('unexpected write');},async get(){return Buffer.from('image');},async remove(){},async exists(){return false;},async removeDocument(){},async removeRawDocument(){}};
function adapter(hooks:{ocr?:()=>Promise<void>;extract?:()=>Promise<void>}={}):AnalysisAdapter{
  return{mode:'local',async ocr(input,_signal,beforeSend){await beforeSend?.();await hooks.ocr?.();return{page_number:input.page_number,text:'参加票は4月13日の登校時まで',blocks:[{block_key:`p${input.page_number}-b4`,page_number:input.page_number,text:'参加票は4月13日の登校時まで'}]} satisfies OcrPage;},async extract(_pages,_schema,_signal,beforeSend){await beforeSend?.();await hooks.extract?.();return structuredClone(example);},usage(){return{actual_micros:250,vision_pages:1,input_tokens:10,output_tokens:20,price_version:'test-v1',basis:'metered_estimate'};}};
}
test('worker normal completion validates boundaries and persists only candidates; duplicate task is ignored',async()=>{
  const repo=new FakeRepository();const deps={repository:repo,storage,schema,adapter:async()=>adapter()};
  assert.equal(await runExtraction(repo.lease.id,deps),'processed');assert.equal(repo.starts,1);assert(repo.checks>=7);assert.equal(repo.finished?.candidates.length,1);assert.equal(repo.costs[0].actual_micros,250);
  assert.equal(await runExtraction(repo.lease.id,deps),'ignored');assert.equal(repo.starts,1);
});
test('revocation after first OCR stops subsequent page and AI submissions',async()=>{
  const repo=new FakeRepository();repo.lease.pages.push({...repo.lease.pages[0],page_number:2});let calls=0;let ai=0;
  const processor=adapter({ocr:async()=>{calls++;repo.valid=false;},extract:async()=>{ai++;}});
  assert.equal(await runExtraction(repo.lease.id,{repository:repo,storage,schema,adapter:async()=>processor}),'failed');
  assert.equal(calls,1);assert.equal(ai,0);assert.equal(repo.finished,undefined);assert.equal(repo.costs[0].actual_micros,250);assert.equal(repo.failure?.code,'STALE_LEASE');
});
test('late AI response after deletion or lease loss records cost but never resurrects candidates',async()=>{
  const repo=new FakeRepository();
  assert.equal(await runExtraction(repo.lease.id,{repository:repo,storage,schema,adapter:async()=>adapter({extract:async()=>{repo.valid=false;}})}),'failed');
  assert.equal(repo.finished,undefined);assert.equal(repo.costs.length,1);assert.equal(repo.costs[0].actual_micros,250);assert.equal(repo.failure?.retryable,false);
});
test('budget stop prevents the next external send while an already-returned result can still be saved',async()=>{
  const stopped=new FakeRepository();let aiCalls=0;
  await runExtraction(stopped.lease.id,{repository:stopped,storage,schema,adapter:async()=>adapter({ocr:async()=>{stopped.budgetEnabled=false;},extract:async()=>{aiCalls++;}})});
  assert.equal(aiCalls,0);assert.equal(stopped.failure?.code,'BUDGET_STOP');assert.equal(stopped.finished,undefined);
  const completed=new FakeRepository();
  assert.equal(await runExtraction(completed.lease.id,{repository:completed,storage,schema,adapter:async()=>adapter({extract:async()=>{completed.budgetEnabled=false;}})}),'processed');assert(completed.finished);assert.equal(completed.costs[0].actual_micros,250);
});
test('deadline abort rejects late results and requests bounded DB retry',async()=>{
  const repo=new FakeRepository();
  await runExtraction(repo.lease.id,{repository:repo,storage,schema,attemptTimeoutMs:10,adapter:async()=>adapter({extract:async()=>{await new Promise(resolve=>setTimeout(resolve,30));}})});
  assert.equal(repo.finished,undefined);assert.equal(repo.failure?.code,'ATTEMPT_TIMEOUT');assert.equal(repo.failure?.retryable,true);assert.equal(repo.costs[0].actual_micros,null);
  await new Promise(resolve=>setTimeout(resolve,40));assert.equal(repo.costs.at(-1)?.actual_micros,250);assert.equal(repo.finished,undefined);
});
test('unresponsive provider cannot hold worker past its attempt deadline',async()=>{
  const repo=new FakeRepository();const started=Date.now();
  await runExtraction(repo.lease.id,{repository:repo,storage,schema,attemptTimeoutMs:10,adapter:async()=>adapter({extract:async()=>{await new Promise(()=>{});}})});
  assert(Date.now()-started<2000);assert.equal(repo.failure?.code,'ATTEMPT_TIMEOUT');assert.equal(repo.costs[0].actual_micros,null);
});
test('refusal and unknown cost are retained distinctly from normal zero candidates',async()=>{
  const repo=new FakeRepository();const processor=adapter({extract:async()=>{throw new ProcessingError('AI_REFUSAL');}});
  processor.usage=()=>({actual_micros:null,vision_pages:1,input_tokens:0,output_tokens:0,price_version:'test',basis:'unknown'});
  await runExtraction(repo.lease.id,{repository:repo,storage,schema,adapter:async()=>processor});assert.equal(repo.failure?.code,'AI_REFUSAL');assert.equal(repo.failure?.retryable,false);assert.equal(repo.costs[0].actual_micros,null);assert.equal(repo.finished,undefined);
});
test('outbox failure stays pending and successful delivery is acknowledged',async()=>{
  const repo=new FakeRepository();repo.events=[{id:randomUUID(),topic:'extraction',aggregate_id:repo.lease.id,lease_token:randomUUID(),payload:{job_id:repo.lease.id},next_attempt_at:new Date().toISOString()}];
  await dispatchOutbox(repo,{async enqueue(){throw new Error('offline');}});assert.deepEqual(repo.acks,[false]);
  await dispatchOutbox(repo,{async enqueue(){}});assert.deepEqual(repo.acks,[false,true]);
});
test('failed physical deletion is not marked complete; orphan-prefix scan runs before purge',async()=>{
  const repo=new FakeRepository();repo.deletionTasks=[{id:randomUUID(),target_id:repo.lease.document_id,target_epoch:2,scope:'original',targets:{object_keys:['test'],document_ids:[repo.lease.document_id]}}];
  const directory=await mkdtemp(join(tmpdir(),'schoolflow-journal-'));let scanned=0;
  try {
    const failed={...storage,async remove(){throw new Error('storage unavailable');}};
    assert.deepEqual(await runMaintenance(repo,failed,join(directory,'journal.jsonl')),{completed:0,pending:1});assert.equal(repo.purged,0);
    const succeeds={...storage,async removeDocument(){scanned++;}};
    assert.deepEqual(await runMaintenance(repo,succeeds,join(directory,'journal.jsonl')),{completed:1,pending:0});assert.equal(scanned,1);assert.equal(repo.purged,1);
    const journal=await readFile(join(directory,'journal.jsonl'),'utf8');assert(!journal.includes('object_keys'));assert(!journal.includes('参加票'));
  }finally{await rm(directory,{recursive:true,force:true});}
});
