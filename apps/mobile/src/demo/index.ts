import {suggestedAction,validateAction,validDate,type Action} from '../../../../packages/domain/actions';
import {createIcs,type CalendarOptions} from '../../../../packages/domain/calendar';
import type {DemoState,DemoRuntime,DemoLoadResult,DemoRepository,StringStore,DemoMutationResult,DemoReceipt,DemoDocument,DemoCandidate,DemoItem,DemoSelection,DemoSample} from './types';
export type * from './types';

export const DEMO_STORAGE_KEY='schoolflow.mobile.synthetic-demo';
export const DEMO_SCHEMA_VERSION=2;
const MAX_STORAGE_CHARACTERS=4_000_000;
const acknowledgements=['date_unknown','scope_unassigned','inferred_date','evidence_unverified','conditional_item','prepare_after_required','amount_unknown','end_missing'];
const queues=new WeakMap<StringStore,Promise<unknown>>();
export class DemoError extends Error {
  constructor(public readonly code:string,message:string){super(message);this.name='DemoError';}
}
function fail(code:string,message:string):never{throw new DemoError(code,message);}
const copy=<T>(value:T):T=>JSON.parse(JSON.stringify(value)) as T;
function serial<T>(store:StringStore,run:()=>Promise<T>):Promise<T>{
  const result=(queues.get(store)??Promise.resolve()).then(run,run);queues.set(store,result.catch(()=>undefined));return result;
}
function canonical(value:unknown):string {
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  if(value&&typeof value==='object')return '{'+Object.keys(value).sort().filter(key=>(value as Action)[key]!==undefined).map(key=>JSON.stringify(key)+':'+canonical((value as Action)[key])).join(',')+'}';
  return JSON.stringify(value)??'null';
}
const object=(value:unknown):value is Action=>Boolean(value)&&typeof value==='object'&&!Array.isArray(value);
const identity=(value:unknown):value is string=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(value);
const version=(value:unknown)=>Number.isSafeInteger(value)&&Number(value)>0;
const timestamp=(value:unknown)=>typeof value==='string'&&Number.isFinite(Date.parse(value));
const dateTime=(value:unknown):value is string=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/.test(value)&&validDate(value.slice(0,10))&&Number.isFinite(Date.parse(value));
function normalizeAction(value:Action):Action {
  if(!object(value)||!['event','task','material','payment'].includes(value.type)||!['household','unassigned'].includes(value.scope)||!['date','datetime','unknown'].includes(value.date_mode))fail('INVALID_INPUT','種類・対象・日付を確認してください。');
  if(typeof value.title!=='string'||value.title.trim().length<1||value.title.trim().length>120)fail('INVALID_INPUT','タイトルは1〜120文字で入力してください。');
  for(const name of ['description','condition_text','date_expression','payment_method_note'])if(value[name]!=null&&(typeof value[name]!=='string'||value[name].length>4000))fail('INVALID_INPUT','入力した文章が長すぎます。');
  if(value.amount_jpy!=null&&(!Number.isSafeInteger(value.amount_jpy)||value.amount_jpy<0||value.amount_jpy>1_000_000_000))fail('INVALID_INPUT','金額は0以上の整数で入力してください。');
  if(value.due_time!=null&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(value.due_time))fail('INVALID_DATE','時刻を確認してください。');
  for(const name of ['start_at','end_at'])if(value[name]!=null&&!dateTime(value[name]))fail('INVALID_DATE','日時を確認してください。');
  const ack=value.acknowledgements??{};
  if(!object(ack)||Object.entries(ack).some(([key,entry])=>!acknowledgements.includes(key)||typeof entry!=='boolean'))fail('INVALID_INPUT','確認項目を見直してください。');
  if(value.status!=null&&!['open','in_progress','done','cancelled'].includes(value.status))fail('INVALID_INPUT','項目の状態を確認してください。');
  if(value.amount_basis!=null&&!['not_applicable','per_child','household_total','unknown'].includes(value.amount_basis))fail('INVALID_INPUT','金額の単位を確認してください。');
  if(value.date_mode==='datetime'&&value.type!=='event'&&!value.due_time)fail('INVALID_DATE','日付と時刻を選んだ場合は期限時刻を入力してください。');
  const result={...suggestedAction(value),...value,title:value.title.trim(),timezone:'Asia/Tokyo',acknowledgements:ack};
  try{return validateAction(result);}catch(error){fail(error instanceof Error?error.message:'INVALID_INPUT','日付・対象・金額と確認欄を見直してください。');}
}
function checkReview(candidate:DemoCandidate,value:Action){
  const codes=new Set(candidate.issues.map(issue=>issue.code.toLowerCase()));
  for(const flag of candidate.original.inference_flags??[])codes.add(String(flag).toLowerCase());
  const primary=value.type==='event'?(value.date_mode==='datetime'?'start_at':'start_date'):'due_date';
  if(value.date_mode!=='unknown'){
    if(['weekday_mismatch','relative_base_missing'].some(code=>codes.has(code))&&value[primary]===candidate.original[primary])fail('DATE_CORRECTION_REQUIRED','日付の不一致は確認欄だけでは確定できません。日付を訂正するか未定にしてください。');
    if(['invalid_date','date_order_invalid'].some(code=>codes.has(code))&&!['due_date','start_date','end_date','start_at','end_at','required_on','prepare_on'].some(field=>value[field]!==candidate.original[field]))fail('DATE_CORRECTION_REQUIRED','不正な日付を訂正するか未定にしてください。');
  }
  for(const code of codes){
    let ack:string|null=null;
    switch(code){
      case 'year_inferred':case 'relative_date':case 'weekday_mismatch':case 'date_order_invalid':ack=value.date_mode==='unknown'?'date_unknown':'inferred_date';break;
      case 'date_unknown':case 'invalid_date':case 'relative_base_missing':ack=value.date_mode==='unknown'?'date_unknown':'inferred_date';break;
      case 'evidence_unverified':ack='evidence_unverified';break;
      case 'conditional':case 'repeating_unsupported':ack='conditional_item';break;
      case 'amount_unit_unknown':case 'amount_unknown':ack=value.type==='payment'?'amount_unknown':null;break;
      case 'prepare_after_required':ack=value.type==='material'&&value.prepare_on&&value.required_on&&value.prepare_on>value.required_on?'prepare_after_required':null;break;
      case 'audience_unknown':case 'scope_unassigned':ack=value.scope==='unassigned'?'scope_unassigned':null;break;
      case 'end_missing':ack=value.date_mode==='unknown'?'date_unknown':value.type==='event'&&!value.end_date&&!value.end_at?'end_missing':null;break;
      default:fail('REVIEW_REQUIRED','未対応の確認課題があります。この候補は確定できません。');
    }
    if(ack&&!value.acknowledgements?.[ack])fail('REVIEW_REQUIRED','原文根拠と確認課題を読み、確認欄を選択してください。');
  }
}
function empty(runtime:DemoRuntime):DemoState{return{schemaVersion:2,revision:0,updatedAt:runtime.now(),documents:[],items:[],receipts:[]};}
function actionShape(value:unknown):value is Action {
  if(!object(value)||!['event','task','material','payment'].includes(value.type)||!['household','unassigned'].includes(value.scope)||!['date','datetime','unknown'].includes(value.date_mode)||typeof value.title!=='string'||value.title.length>120)return false;
  for(const key of ['description','date_expression','condition_text','payment_method_note','due_date','due_time','start_date','end_date','start_at','end_at','required_on','prepare_on'])if(value[key]!=null&&typeof value[key]!=='string')return false;
  for(const key of ['inference_flags','child_ids'])if(value[key]!=null&&(!Array.isArray(value[key])||!value[key].every((entry:unknown)=>typeof entry==='string')))return false;
  if(value.acknowledgements!=null&&(!object(value.acknowledgements)||Object.values(value.acknowledgements).some(entry=>typeof entry!=='boolean')))return false;
  return value.amount_jpy==null||Number.isSafeInteger(value.amount_jpy);
}
function validState(state:Action):state is DemoState {
  if(state.schemaVersion!==2||!Number.isSafeInteger(state.revision)||state.revision<0||!timestamp(state.updatedAt)||!Array.isArray(state.documents)||!Array.isArray(state.items)||!Array.isArray(state.receipts)||state.documents.length>200||state.items.length>1000||state.receipts.length>1000)return false;
  const ids=new Set<string>();
  const evidence=(value:unknown)=>Array.isArray(value)&&value.every(entry=>object(entry)&&Number.isInteger(entry.page_number)&&entry.page_number>0&&typeof entry.field==='string'&&typeof entry.excerpt==='string'&&entry.excerpt.length<=500&&Array.isArray(entry.block_keys));
  for(const doc of state.documents){
    if(!object(doc)||!identity(doc.id)||ids.has(doc.id)||!version(doc.version)||!identity(doc.sampleId)||typeof doc.title!=='string'||!['PNG','JPEG','PDF'].includes(doc.format)||!timestamp(doc.createdAt)||!['available','deleted'].includes(doc.originalState)||!Array.isArray(doc.pages)||!Array.isArray(doc.candidates))return false;
    ids.add(doc.id);
    if(!doc.pages.every((page:Action)=>object(page)&&Number.isInteger(page.pageNumber)&&page.pageNumber>0&&typeof page.evidenceText==='string'))return false;
    for(const candidate of doc.candidates){
      if(!object(candidate)||!identity(candidate.id)||ids.has(candidate.id)||!version(candidate.version)||!actionShape(candidate.original)||candidate.edited!==null&&!actionShape(candidate.edited)||!evidence(candidate.evidence)||!Array.isArray(candidate.issues)||!candidate.issues.every((issue:Action)=>object(issue)&&typeof issue.code==='string'&&typeof issue.message==='string'&&['warning','error'].includes(issue.severity)))return false;
      if(candidate.edited!==null){try{normalizeAction(candidate.edited);}catch{return false;}}
      if(candidate.confirmedItemId!==null&&!identity(candidate.confirmedItemId))return false;ids.add(candidate.id);
    }
  }
  for(const item of state.items){
    if(!object(item)||!identity(item.id)||ids.has(item.id)||!version(item.version)||!actionShape(item.value)||!evidence(item.evidence)||!['available','deleted','none'].includes(item.originalState)||!timestamp(item.createdAt)||!timestamp(item.updatedAt)||typeof item.calendarUid!=='string'||!/^[a-zA-Z0-9@._-]{1,160}$/.test(item.calendarUid))return false;
    try{normalizeAction(item.value);}catch{return false;}ids.add(item.id);
    if(item.sourceDocumentId!==null&&!state.documents.some((doc:DemoDocument)=>doc.id===item.sourceDocumentId))return false;
  }
  const operations=new Set<string>();
  return state.receipts.every((receipt:DemoReceipt)=>{if(!object(receipt)||!identity(receipt.operationId)||operations.has(receipt.operationId)||typeof receipt.request!=='string'||receipt.documentId!==undefined&&!identity(receipt.documentId)||receipt.itemIds!==undefined&&(!Array.isArray(receipt.itemIds)||!receipt.itemIds.every(identity)))return false;operations.add(receipt.operationId);return true;});
}
async function read(store:StringStore,runtime:DemoRuntime):Promise<DemoLoadResult>{
  let raw:string|null;
  try{raw=await store.getItem(DEMO_STORAGE_KEY);}catch{return{status:'unavailable',message:'端末のデモ保存領域を読めませんでした。再試行してください。',rawPreserved:true};}
  if(raw===null)return{status:'ready',state:empty(runtime),migrated:false};
  if(raw.length>MAX_STORAGE_CHARACTERS)return{status:'corrupt',message:'デモ保存データのサイズを確認できません。自動では消去しません。設定から明示的に初期化できます。',rawPreserved:true};
  try{
    const parsed=JSON.parse(raw);
    if(!object(parsed))throw new Error('shape');
    if(parsed.schemaVersion!==1&&parsed.schemaVersion!==2)return{status:'unsupported',message:'このアプリより新しい、または未対応の保存形式です。更新を確認してください。データは消去していません。',rawPreserved:true};
    const migrated=parsed.schemaVersion===1;
    if(migrated){
      parsed.schemaVersion=2;parsed.receipts??=[];
      if(!Array.isArray(parsed.items))throw new Error('items');
      for(const item of parsed.items)item.calendarUid??=`${item.id}@schoolflow-mobile-demo`;
    }
    if(!validState(parsed))throw new Error('shape');
    if(migrated){try{await store.setItem(DEMO_STORAGE_KEY,JSON.stringify(parsed));}catch{return{status:'unavailable',message:'保存形式の更新を保存できませんでした。元データを残して再試行を待っています。',rawPreserved:true};}}
    return{status:'ready',state:parsed,migrated};
  }catch{return{status:'corrupt',message:'端末のデモ保存データを読み取れません。自動では消去しません。設定から明示的に初期化できます。',rawPreserved:true};}
}
export function createDemoRepository(store:StringStore,runtime:DemoRuntime):DemoRepository {
  const current=async()=>{const loaded=await read(store,runtime);if(loaded.status!=='ready')fail(loaded.status.toUpperCase(),loaded.message);return loaded.state;};
  const document=(state:DemoState,id:string)=>state.documents.find(doc=>doc.id===id)??fail('NOT_FOUND','資料が見つかりません。');
  const persist=async(state:DemoState)=>{
    if(!validState(state))fail('INVALID_STATE','デモデータを安全に保存できません。');
    const encoded=JSON.stringify(state);if(encoded.length>MAX_STORAGE_CHARACTERS)fail('STORAGE_LIMIT','デモ保存の上限です。不要なデータを削除してください。');
    try{await store.setItem(DEMO_STORAGE_KEY,encoded);}catch{fail('SAVE_FAILED','端末へ保存できませんでした。保存済みとは扱っていません。再試行してください。');}
  };
  const mutate=(operationId:string,input:unknown,change:(state:DemoState)=>Omit<DemoMutationResult,'state'>,destructive=false)=>serial(store,async()=>{
    if(!identity(operationId))fail('INVALID_OPERATION','操作識別子を確認できません。');
    const state=await current(),request=canonical(input),previous=state.receipts.find(receipt=>receipt.operationId===operationId);
    if(previous){if(previous.request!==request)fail('IDEMPOTENCY_CONFLICT','同じ操作の内容が変わりました。画面を開き直してください。');return{state:copy(state),documentId:previous.documentId,itemIds:copy(previous.itemIds??[])};}
    if(state.receipts.length>=1000&&!destructive)fail('STORAGE_LIMIT','確認版の操作上限です。必要な内容を共有した後、デモを初期化してください。');
    const result=change(state);state.revision++;state.updatedAt=runtime.now();if(state.receipts.length<1000)state.receipts.push({operationId,request,...result});
    await persist(state);return{state:copy(state),...result};
  });
  const makeItem=(value:Action,source?:{doc:DemoDocument;candidate:DemoCandidate}):DemoItem=>{
    const id=runtime.id(),now=runtime.now();
    return{id,version:1,value:normalizeAction(value),sourceDocumentId:source?.doc.id??null,sourceCandidateId:source?.candidate.id??null,sourceSampleId:source?.doc.sampleId??null,originalState:source?'available':'none',evidence:copy(source?.candidate.evidence??[]),createdAt:now,updatedAt:now,calendarUid:`${id}@schoolflow-mobile-demo`};
  };
  return{
    load:()=>serial(store,()=>read(store,runtime)),
    importSample:(sample:DemoSample,operationId:string)=>mutate(operationId,{type:'import',sampleId:sample.id},state=>{
      if(!identity(sample.id)||!['PNG','JPEG','PDF'].includes(sample.format)||sample.pages.length<1||sample.pages.length>5||state.documents.length>=200)fail('INVALID_SAMPLE','同梱サンプルを選んでください。');
      const doc:DemoDocument={id:runtime.id(),version:1,sampleId:sample.id,title:sample.title,format:sample.format,createdAt:runtime.now(),originalState:'available',pages:sample.pages.map(page=>({pageNumber:page.pageNumber,evidenceText:page.evidenceText})),candidates:[]};
      for(const page of sample.pages)for(const source of page.candidates){
        const original={...suggestedAction(source),inference_flags:copy(source.inference_flags??[])};
        doc.candidates.push({id:runtime.id(),version:1,original,edited:null,evidence:copy(source.evidence),issues:copy(source.issues),confirmedItemId:null});
      }
      if(doc.candidates.length>50)fail('INVALID_SAMPLE','同梱サンプルの候補数を確認できません。');
      state.documents.push(doc);return{documentId:doc.id};
    }),
    updateCandidate:(documentId:string,candidateId:string,value:Action,expectedVersion:number,operationId:string)=>mutate(operationId,{type:'edit',documentId,candidateId,value,expectedVersion},state=>{
      const doc=document(state,documentId),candidate=doc.candidates.find(entry=>entry.id===candidateId)??fail('NOT_FOUND','候補が見つかりません。');
      if(candidate.version!==expectedVersion)fail('VERSION_CONFLICT','候補が更新されています。開き直してください。');
      if(doc.originalState!=='available'||candidate.confirmedItemId)fail('ALREADY_CONFIRMED','確定済みまたは削除された候補は訂正できません。');
      candidate.edited=normalizeAction(value);candidate.version++;doc.version++;return{documentId};
    }),
    confirm:(documentId:string,selections:DemoSelection[],expectedDocumentVersion:number,operationId:string)=>mutate(operationId,{type:'confirm',documentId,selections,expectedDocumentVersion},state=>{
      const doc=document(state,documentId);
      if(doc.version!==expectedDocumentVersion)fail('VERSION_CONFLICT','資料が更新されています。確認画面を開き直してください。');
      if(doc.originalState!=='available'||selections.length<1||selections.length>50||new Set(selections.map(value=>value.candidateId)).size!==selections.length)fail('INVALID_SELECTION','確定する候補を選んでください。');
      if(state.items.length+selections.length>1000)fail('STORAGE_LIMIT','確認版の項目数上限です。');
      const itemIds:string[]=[];
      for(const selection of selections){
        const candidate=doc.candidates.find(entry=>entry.id===selection.candidateId)??fail('NOT_FOUND','候補が見つかりません。');
        if(candidate.version!==selection.version)fail('VERSION_CONFLICT','候補が更新されています。');
        if(candidate.confirmedItemId)fail('ALREADY_CONFIRMED','この候補は確定済みです。');
        const value=normalizeAction(selection.value);checkReview(candidate,value);
        const item=makeItem(value,{doc,candidate});state.items.push(item);itemIds.push(item.id);candidate.confirmedItemId=item.id;candidate.edited=copy(value);candidate.version++;
      }
      doc.version++;return{documentId,itemIds};
    }),
    createManual:(value:Action,operationId:string)=>mutate(operationId,{type:'manual',value},state=>{if(state.items.length>=1000)fail('STORAGE_LIMIT','確認版の項目数上限です。');const item=makeItem(value);state.items.push(item);return{itemIds:[item.id]};}),
    deleteDocument:(documentId:string,mode:'original'|'with_items',operationId:string)=>mutate(operationId,{type:'delete_document',documentId,mode},state=>{
      if(!['original','with_items'].includes(mode))fail('INVALID_INPUT','削除対象を確認してください。');
      const doc=document(state,documentId);for(const receipt of state.receipts)if(receipt.documentId===documentId)receipt.request='[deleted]';doc.originalState='deleted';doc.pages=[];doc.candidates=[];doc.title='削除済みサンプル';doc.version++;
      if(mode==='with_items')state.items=state.items.filter(item=>item.sourceDocumentId!==documentId);
      else for(const item of state.items)if(item.sourceDocumentId===documentId){item.originalState='deleted';item.version++;item.updatedAt=runtime.now();}
      return{documentId};
    },true),
    deleteItem:(itemId:string,operationId:string)=>mutate(operationId,{type:'delete_item',itemId},state=>{state.items=state.items.filter(item=>item.id!==itemId);for(const receipt of state.receipts)if(receipt.itemIds?.includes(itemId))receipt.request='[deleted]';return{itemIds:[itemId]};},true),
    reset:(options:{confirmed:true})=>serial(store,async()=>{if(options?.confirmed!==true)fail('CONFIRMATION_REQUIRED','この端末のデモを初期化する確認が必要です。');const state=empty(runtime);await persist(state);return{state};}),
    exportIcs:(itemId:string,options:CalendarOptions)=>serial(store,async()=>{
      const state=await current(),item=state.items.find(entry=>entry.id===itemId)??fail('NOT_FOUND','確定項目が見つかりません。');
      if(!object(options)||!['original','all_day'].includes(options.presentation)||typeof options.title!=='string'||!options.title.trim()||options.title.length>120||typeof options.notes!=='string'||options.notes.length>4000)fail('INVALID_INPUT','ICSのタイトルとメモを確認してください。');
      if(options.confirmed_end_date!=null&&(typeof options.confirmed_end_date!=='string'||!validDate(options.confirmed_end_date)))fail('INVALID_DATE','ICSの終了日を確認してください。');
      if(options.confirmed_end_at!=null&&!dateTime(options.confirmed_end_at))fail('INVALID_DATE','ICSの終了日時を確認してください。');
      const icsText=createIcs({...item.value,id:item.id,version:item.version},item.calendarUid,options,new Date(runtime.now()));
      return{itemId,icsText,filename:`schoolflow-demo-${item.id}.ics`,warning:'共有画面へ引き渡しても、カレンダーへの保存は確認できません。再読込で重複する場合があります。'};
    })
  };
}
