import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { FixtureAdapter, createAnalysisAdapter } from '../../services/worker/src/adapters.js';
import { validateExtraction, readExtractionSchema, type Extraction, type OcrPage } from '../../services/worker/src/extraction.js';

const schema=await readExtractionSchema(fileURLToPath(new URL('../../packages/contracts/design/contracts/extraction.schema.json',import.meta.url)));
const examples=JSON.parse(await readFile(new URL('../../packages/contracts/design/contracts/examples.json',import.meta.url),'utf8')) as {valid_extraction:Extraction};
const ocr:OcrPage[]=[{page_number:1,text:'参加票は4月13日の登校時まで',blocks:[{page_number:1,block_key:'p1-b4',text:'参加票は4月13日の登校時まで'}]}];
test('canonical candidate preserves evidence, dates without synthetic times, and unknown raw invalid dates',()=>{
  const result=validateExtraction(examples.valid_extraction,ocr,schema);assert.equal(result.candidates[0].due_time,null);assert.equal(result.candidates[0].evidence_verified,true);
  const invalid=structuredClone(examples.valid_extraction);invalid.candidates[0].due_date='2027-02-30';
  const normalized=validateExtraction(invalid,ocr,schema).candidates[0];assert.equal(normalized.due_date,null);assert.equal(normalized.date_mode,'unknown');assert.equal(normalized.raw_model.due_date,'2027-02-30');assert(normalized.issues.some(i=>i.code==='INVALID_DATE'));
});
test('bad fields/duplicate indices/overflow do not silently become zero candidates',()=>{
  const invalid=structuredClone(examples.valid_extraction);invalid.candidates[0].household_id='not-allowed';assert.throws(()=>validateExtraction(invalid,ocr,schema),/AI_SCHEMA_INVALID/);
  const dup=structuredClone(examples.valid_extraction);dup.candidates.push({...dup.candidates[0]});assert.throws(()=>validateExtraction(dup,ocr,schema),/AI_SCHEMA_INVALID/);
  const overflow=structuredClone(examples.valid_extraction);overflow.overflow_detected=true;assert.throws(()=>validateExtraction(overflow,ocr,schema),/TOO_MANY_CANDIDATES/);
  const unreadable=structuredClone(examples.valid_extraction);unreadable.readability='unreadable';unreadable.candidates=[];assert.throws(()=>validateExtraction(unreadable,ocr,schema),/OCR_UNREADABLE/);
  const empty=structuredClone(examples.valid_extraction);empty.candidates=[];assert.equal(validateExtraction(empty,ocr,schema).result_kind,'no_candidates');
});
test('unverified citations are not displayed as source excerpts; weekday mismatch is a distinct issue',()=>{
  const raw=structuredClone(examples.valid_extraction);raw.candidates[0].evidence[0].excerpt='invented';raw.candidates[0].date_expression='2026年12月9日（月）';
  const candidate=validateExtraction(raw,ocr,schema).candidates[0];assert.equal(candidate.evidence[0].excerpt,'');assert.equal(candidate.raw_model.evidence[0].excerpt,'invented');assert(candidate.issues.some(i=>i.code==='WEEKDAY_MISMATCH'));assert.equal(candidate.evidence_verified,false);
});
test('local adapter rejects arbitrary uploads; selected fixture pages yield only their own candidates',async()=>{
  const manifest=JSON.parse(await readFile(new URL('../fixtures/fixture-manifest.json',import.meta.url),'utf8')) as {files:Array<{name:string;sha256:string}>};
  const adapter=await FixtureAdapter.create();const signal=new AbortController().signal;
  await assert.rejects(adapter.ocr({page_number:1,bytes:Buffer.from('arbitrary'),fixture_source:{original_sha256:'0'.repeat(64),source_page_number:1}},signal),/LOCAL_FIXTURE_ONLY/);
  const pdf=manifest.files.find(f=>f.name.endsWith('.pdf'))!;
  const page=await adapter.ocr({page_number:1,bytes:Buffer.from('not used'),fixture_source:{original_sha256:pdf.sha256,source_page_number:2}},signal);
  const value=await adapter.extract([page],schema,signal);assert.equal(value.candidates.length,1);assert.equal(value.candidates[0].type,'payment');assert.equal(value.candidates[0].evidence[0].page_number,1);
  const emptyAdapter=await FixtureAdapter.create();const noAction=await emptyAdapter.ocr({page_number:1,bytes:Buffer.alloc(0),fixture_source:{original_sha256:pdf.sha256,source_page_number:3}},signal);assert.equal((await emptyAdapter.extract([noAction],schema,signal)).candidates.length,0);
});
test('live adapter missing configuration fails explicitly without mock fallback',async()=>{
  await assert.rejects(createAnalysisAdapter({SF_MODE:'live',NODE_ENV:'test'}),/MISSING_OPENAI_API_KEY/);
  await assert.rejects(createAnalysisAdapter({SF_MODE:'typo',NODE_ENV:'test'}),/MODE_REQUIRED/);
});
test('all four candidate types remain separate reviewable candidates with source evidence',()=>{
  const raw=structuredClone(examples.valid_extraction);
  raw.candidates=['event','task','material','payment'].map((type,index)=>({...structuredClone(examples.valid_extraction.candidates[0]),candidate_index:index+1,type,...(type==='event'?{due_date:null,start_date:'2027-04-13',end_date:'2027-04-14'}:{}),...(type==='material'?{required_on:'2027-04-13',prepare_on:null}:{}),...(type==='payment'?{amount_jpy:500,amount_basis:'household_total'}:{})}));
  const result=validateExtraction(raw,ocr,schema);assert.deepEqual(result.candidates.map(c=>c.type),['event','task','material','payment']);assert(result.candidates.every(c=>c.evidence_verified));
});
test('relative dates without issue date are flagged and conditional/era source wording is retained',()=>{
  const raw=structuredClone(examples.valid_extraction);raw.document.issue_date=null;raw.candidates[0].date_expression='令和8年度の明日まで';raw.candidates[0].condition_text='希望者のみ';raw.candidates[0].inference_flags=['relative_date','conditional'];
  const result=validateExtraction(raw,ocr,schema).candidates[0];assert(result.issues.some(i=>i.code==='RELATIVE_BASE_MISSING'));assert.equal(result.date_expression,'令和8年度の明日まで');assert.equal(result.condition_text,'希望者のみ');assert(result.inference_flags.includes('conditional'));
});
