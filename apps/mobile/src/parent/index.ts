import {candidateFingerprint,canonical,emptyParentValue,extractSchoolText} from './extraction';
import {digestText} from './digest';
import {approvedCalendarPayload} from '../../modules/schoolflow-calendar/payload';
import {mediaSchema,pageSchema,parseState,payloadSchema,targetSchema,validValue} from './schema';
import type {CalendarOperation,CalendarPayload,ParentCandidate,ParentDocument,ParentItem,ParentLoadResult,ParentRepository,ParentResult,ParentRuntime,ParentState,ParentValue,StringStore} from './types';
export * from './types';
export {emptyParentValue,extractSchoolText,candidateFingerprint};
export const PARENT_STORAGE_KEY='schoolflow.parent.private.v1';
const STORAGE_LIMIT_BYTES=8*1024*1024;
function utf8Length(text:string):number{let length=0;for(const character of text){const code=character.codePointAt(0)!;length+=code<=0x7f?1:code<=0x7ff?2:code<=0xffff?3:4;}return length;}
export class ParentError extends Error{constructor(public readonly code:string,message:string){super(message);this.name='ParentError';}}
function fail(code:string,message:string):never{throw new ParentError(code,message);}
const copy=<T>(value:T):T=>JSON.parse(JSON.stringify(value)) as T;
const queues=new WeakMap<StringStore,Promise<unknown>>();
function serial<T>(store:StringStore,run:()=>Promise<T>):Promise<T>{const result=(queues.get(store)??Promise.resolve()).then(run,run);queues.set(store,result.catch(()=>undefined));return result;}
const identity=(value:string)=>typeof value==='string'&&/^[A-Za-z0-9_.:-]{1,160}$/.test(value);
function initial(runtime:ParentRuntime):ParentState{return{schemaVersion:1,revision:0,updatedAt:runtime.now(),documents:[],items:[],batches:[],receipts:[],settings:{calendarTarget:null,calendarConsent:false,offlineOnly:true},pendingMediaDeletion:[],confirmedSourceKeys:[]};}
function assertValue(value:ParentValue){if(!validValue(value,true))fail('INVALID_VALUE','タイトル、日付、時刻、金額を確認してください。');}
function review(candidate:ParentCandidate,value:ParentValue,acknowledged:string[]){
  assertValue(value);if(!Array.isArray(acknowledged)||acknowledged.some(code=>typeof code!=='string'))fail('REVIEW_REQUIRED','確認事項を選択してください。');
  for(const entry of candidate.issues){
    if(entry.severity==='error'){
      if(entry.code==='MULTIPLE_DATES'&&value.date!==null&&value.date===candidate.original.date&&!acknowledged.includes(entry.code))fail('REVIEW_REQUIRED','複数の日付の用途を確認してください。');
      if(['WEEKDAY_MISMATCH','INVALID_DATE','DATE_ORDER'].includes(entry.code)&&value.date!==null&&value.date===candidate.original.date&&value.endDate===candidate.original.endDate)fail('DATE_CORRECTION_REQUIRED','日付の矛盾を訂正するか、日付未定にしてください。');
      if(['INVALID_TIME','TIME_ORDER'].includes(entry.code)&&value.startTime===candidate.original.startTime&&value.endTime===candidate.original.endTime)fail('TIME_CORRECTION_REQUIRED','時刻を訂正するか未定にしてください。');
    }
    if(!acknowledged.includes(entry.code))fail('REVIEW_REQUIRED','原文と確認事項を読んでから確定してください。');
  }
}
/** No OCR, amounts or evidence are included. Notes/location are separately approved. */
export function calendarPayload(value:ParentValue,includeLocation=false,includeNotes=false):CalendarPayload{
  assertValue(value);if(!value.date||value.cancelled)fail('CALENDAR_DATE_REQUIRED','日付が未定、または中止の項目は新規登録できません。');
  const allDay=value.startTime===null;
  if(!allDay&&!value.endTime)fail('CALENDAR_END_REQUIRED','カレンダーへ登録する終了時刻を確認してください。');
  const startMs=Date.parse(value.date+(allDay?'T00:00:00Z':`T${value.startTime}:00+09:00`));
  const endMs=Date.parse((value.endDate??value.date)+(allDay?'T00:00:00Z':`T${value.endTime}:00+09:00`))+(allDay?86_400_000:0);
  const result:CalendarPayload={title:value.title,startMs,endMs,allDay,timeZone:allDay?'UTC':'Asia/Tokyo',locationApproved:includeLocation,notesApproved:includeNotes,...(includeLocation?{location:value.location}:{}),...(includeNotes?{notes:value.notes}:{})};
  if(!payloadSchema.safeParse(result).success)fail('INVALID_CALENDAR_TIME','開始と終了の日付・時刻を確認してください。');
  try{
    const approved=approvedCalendarPayload(result);
    return{...approved,locationApproved:approved.locationApproved===true,notesApproved:approved.notesApproved===true};
  }catch(error){
    const reason=error instanceof Error?error.message:'';
    if(reason==='CALENDAR_INVALID_LOCATION')fail('CALENDAR_PAYLOAD_INVALID','送信する場所を200文字以内にし、改行や特殊な制御文字を取り除いてください。');
    if(reason==='CALENDAR_INVALID_NOTES')fail('CALENDAR_PAYLOAD_INVALID','送信する補足を1,000文字以内にし、特殊な制御文字を取り除いてください。');
    fail('CALENDAR_PAYLOAD_INVALID','予定名と日時を確認してください。改行のない120文字以内の予定名、2000年以降・2101年より前の日時、366日以内の期間に対応しています。');
  }
}

/** Inject the native encrypted vault. This module never persists plaintext itself. */
export function createParentRepository(store:StringStore,runtime:ParentRuntime):ParentRepository{
  async function load():Promise<ParentLoadResult>{
    let raw:string|null;try{raw=await store.getItem(PARENT_STORAGE_KEY);}catch{return{status:'unavailable',message:'スマートフォンの保存領域を開けませんでした。もう一度試してください。',rawPreserved:true};}
    if(raw===null)return{status:'ready',state:initial(runtime)};
    if(raw.length>STORAGE_LIMIT_BYTES||utf8Length(raw)>STORAGE_LIMIT_BYTES)return{status:'corrupt',message:'保存内容の大きさを確認できません。自動では消去しません。',rawPreserved:true};
    try{const input=JSON.parse(raw);if(input&&typeof input==='object'&&input.schemaVersion!==1)return{status:'unsupported',message:'未対応の保存形式です。内容を消さず、アプリの更新を確認してください。',rawPreserved:true};const state=parseState(input);if(!state)throw new Error('shape');return{status:'ready',state};}catch{return{status:'corrupt',message:'保存内容を読み取れませんでした。自動では初期化しません。',rawPreserved:true};}
  }
  async function current(){const result=await load();if(result.status!=='ready')fail('STORAGE_UNAVAILABLE',result.message);return result.state;}
  async function save(state:ParentState){state.revision++;state.updatedAt=runtime.now();if(!parseState(state))fail('INVALID_STATE','内容を安全に保存できません。入力を確認してください。');const encoded=JSON.stringify(state);if(encoded.length>STORAGE_LIMIT_BYTES||utf8Length(encoded)>STORAGE_LIMIT_BYTES)fail('STORAGE_LIMIT','スマートフォン内の保存上限に達しました。不要な原本や項目を削除してから、もう一度試してください。');try{await store.setItem(PARENT_STORAGE_KEY,encoded);}catch{fail('SAVE_FAILED','保存できませんでした。操作は完了していません。もう一度試してください。');}}
  const document=(state:ParentState,id:string)=>state.documents.find(doc=>doc.id===id)??fail('NOT_FOUND','プリントが見つかりません。');
  const item=(state:ParentState,id:string)=>state.items.find(entry=>entry.id===id)??fail('NOT_FOUND','項目が見つかりません。');
  const expected=(actual:number,wanted:number)=>{if(actual!==wanted)fail('REVISION_CONFLICT','内容が更新されています。画面を開き直してください。');};
  const pending=(state:ParentState,itemId:string)=>state.batches.some(batch=>batch.operations.some(op=>op.itemId===itemId&&op.status==='pending'));
  async function change(operationId:string,request:unknown,run:(state:ParentState)=>Omit<ParentResult,'state'>):Promise<ParentResult>{return serial(store,async()=>{
    if(!identity(operationId))fail('INVALID_OPERATION','操作を確認できません。');const state=await current(),hash=digestText(canonical(request)),receipt=state.receipts.find(entry=>entry.id===operationId);
    if(receipt){if(receipt.request!==hash)fail('OPERATION_CONFLICT','前の操作と内容が違います。画面を開き直してください。');if(receipt.batchId||(request as {action?:unknown})?.action==='calendarHandOff')fail('CALENDAR_ALREADY_PLANNED','このカレンダー操作は準備済みです。前の登録結果を確認してください。');return{state:copy(state),...(receipt.documentId?{documentId:receipt.documentId}:{}),itemIds:receipt.itemIds.filter(id=>state.items.some(entry=>entry.id===id))};}
    const result=run(state);state.receipts.push({id:operationId,request:hash,documentId:result.documentId??null,itemIds:result.itemIds??[],batchId:result.batchId??null});await save(state);return{state:copy(state),...result};
  });}
  function makeItem(value:ParentValue,doc:ParentDocument|null,candidate:ParentCandidate|null):ParentItem{
    assertValue(value);const now=runtime.now();return{id:runtime.id(),revision:1,createdAt:now,updatedAt:now,documentId:doc?.id??null,sourceCandidateId:candidate?.id??null,sourceFingerprint:candidate?.fingerprint??null,fingerprint:candidateFingerprint(value),value:copy(value),evidence:copy(candidate?.evidence??[]),edits:[],calendar:{status:'not_registered',target:null,eventId:null,marker:runtime.id(),signature:null,lastOperationId:null}};
  }
  function available(doc:ParentDocument){if(doc.originalState!=='available')fail('ORIGINAL_DELETED','元のプリントは削除されています。');}
  function assignCandidates(doc:ParentDocument,state:ParentState){for(const candidate of doc.extraction.candidates){candidate.id=runtime.id();candidate.confirmedItemId=state.items.find(entry=>entry.documentId===doc.id&&entry.sourceFingerprint===candidate.fingerprint)?.id??null;if(state.items.some(entry=>entry.documentId!==doc.id&&entry.sourceFingerprint===candidate.fingerprint))candidate.issues.push({code:'DUPLICATE_CANDIDATE',message:'似た内容を以前に保存しています。重複していないか確認してください。',severity:'warning'});}}
  return{
    load,
    importDocument(input,operationId){return change(operationId,{action:'import',input},state=>{
      if(typeof input.title!=='string'||input.title.length>120||!Array.isArray(input.media)||!input.media.length||input.media.length>5||new Set(input.media.map(media=>media.id)).size!==input.media.length||input.media.some(media=>!mediaSchema.safeParse(media).success)||!Array.isArray(input.pages)||input.pages.some(page=>!pageSchema.safeParse(page).success))fail('INVALID_INPUT','プリントと読み取った文字を確認してください。');
      if(input.media.some(media=>state.pendingMediaDeletion.includes(media.id)||state.documents.some(doc=>doc.media.some(ref=>ref.id===media.id))))fail('MEDIA_ALREADY_USED','この原本は既に保存されているか削除待ちです。');
      const doc:ParentDocument={id:runtime.id(),revision:1,title:input.title.trim()||'読み取ったプリント',createdAt:runtime.now(),originalState:'available',media:copy(input.media),originalPages:copy(input.pages),pages:copy(input.pages),textEdits:[],candidateEdits:[],generation:1,extraction:extractSchoolText(input.pages,input.options)};assignCandidates(doc,state);state.documents.push(doc);return{documentId:doc.id};
    });},
    correctText(documentId,pageNumber,text,revision,operationId){return change(operationId,{action:'text',documentId,pageNumber,text,revision},state=>{const doc=document(state,documentId);available(doc);expected(doc.revision,revision);const page=doc.pages.find(entry=>entry.pageNumber===pageNumber);if(!page||typeof text!=='string'||text.length>60_000)fail('INVALID_TEXT','文字の内容とページを確認してください。');doc.textEdits.push({id:runtime.id(),at:runtime.now(),pageNumber,before:page.text,after:text});page.text=text;page.quality='good';doc.extraction={readability:'uncertain',candidates:[],issues:[{code:'REEXTRACT_REQUIRED',message:'訂正した文字から、もう一度内容を読み取ってください。',severity:'warning'}]};doc.revision++;return{documentId};});},
    reextract(documentId,options,revision,operationId){return change(operationId,{action:'extract',documentId,options,revision},state=>{const doc=document(state,documentId);available(doc);expected(doc.revision,revision);doc.extraction=extractSchoolText(doc.pages,options);assignCandidates(doc,state);doc.generation++;doc.revision++;return{documentId};});},
    editCandidate(documentId,candidateId,value,revision,operationId){return change(operationId,{action:'editCandidate',documentId,candidateId,value,revision},state=>{const doc=document(state,documentId);available(doc);const candidate=doc.extraction.candidates.find(entry=>entry.id===candidateId)??fail('NOT_FOUND','読み取った内容が見つかりません。');expected(candidate.revision,revision);if(candidate.confirmedItemId)fail('ALREADY_CONFIRMED','確定済みです。確定した項目を編集してください。');if(!validValue(value))fail('INVALID_VALUE','入力した内容を確認してください。');doc.candidateEdits.push({id:runtime.id(),at:runtime.now(),candidateId,before:copy(candidate.edited??candidate.original),after:copy(value)});candidate.edited=copy(value);candidate.revision++;doc.revision++;return{documentId};});},
    confirm(documentId,selections,revision,operationId){return change(operationId,{action:'confirm',documentId,selections,revision},state=>{
      const doc=document(state,documentId);available(doc);expected(doc.revision,revision);if(!selections.length||selections.length>80||new Set(selections.map(selection=>selection.candidateId)).size!==selections.length)fail('INVALID_SELECTION','登録する項目を選んでください。');const ids:string[]=[];
      for(const selection of selections){const candidate=doc.extraction.candidates.find(entry=>entry.id===selection.candidateId)??fail('NOT_FOUND','内容が見つかりません。');expected(candidate.revision,selection.revision);if(candidate.confirmedItemId||state.confirmedSourceKeys.includes(doc.id+':'+candidate.fingerprint))fail('ALREADY_CONFIRMED','この内容は既に確定しています。削除後の再送は行いません。');review(candidate,selection.value,selection.acknowledgedIssues);const saved=makeItem(selection.value,doc,candidate);state.items.push(saved);ids.push(saved.id);candidate.edited=copy(selection.value);candidate.confirmedItemId=saved.id;candidate.revision++;state.confirmedSourceKeys.push(doc.id+':'+candidate.fingerprint);}
      doc.revision++;return{documentId,itemIds:ids};
    });},
    createManual(value,operationId){return change(operationId,{action:'manual',value},state=>{const saved=makeItem(value,null,null);state.items.push(saved);return{itemIds:[saved.id]};});},
    updateItem(itemId,value,revision,operationId){return change(operationId,{action:'updateItem',itemId,value,revision},state=>{const saved=item(state,itemId);expected(saved.revision,revision);if(pending(state,itemId))fail('CALENDAR_PENDING','カレンダー操作の結果を確認してから編集してください。');assertValue(value);saved.edits.push({at:runtime.now(),before:copy(saved.value),after:copy(value)});saved.value=copy(value);saved.fingerprint=candidateFingerprint(value);saved.revision++;saved.updatedAt=runtime.now();return{itemIds:[itemId]};});},
    deleteOriginals(documentId,operationId){return change(operationId,{action:'deleteOriginals',documentId},state=>{const doc=document(state,documentId);state.pendingMediaDeletion=[...new Set([...state.pendingMediaDeletion,...doc.media.map(media=>media.id)])];doc.media=[];doc.pages=[];doc.originalPages=[];doc.textEdits=[];doc.candidateEdits=[];doc.title='削除済みプリント';doc.originalState='deleted';doc.extraction={readability:'readable',candidates:[],issues:[]};doc.revision++;for(const saved of state.items.filter(entry=>entry.documentId===doc.id))saved.evidence=[];return{documentId};});},
    completeMediaDeletion(mediaIds){return serial(store,async()=>{const state=await current();state.pendingMediaDeletion=state.pendingMediaDeletion.filter(id=>!mediaIds.includes(id));await save(state);return{state};});},
    deleteItem(itemId,revision,operationId){return change(operationId,{action:'deleteItem',itemId,revision},state=>{const saved=item(state,itemId);expected(saved.revision,revision);if(pending(state,itemId))fail('CALENDAR_PENDING','進行中のカレンダー操作を先に確認してください。');state.items=state.items.filter(entry=>entry.id!==itemId);for(const batch of state.batches)batch.operations=batch.operations.filter(op=>op.itemId!==itemId);state.batches=state.batches.filter(batch=>batch.operations.length);return{};});},
    setCalendarSettings(target,consent,offlineOnly){return serial(store,async()=>{const state=await current();if(target&&!targetSchema.safeParse(target).success||typeof consent!=='boolean'||typeof offlineOnly!=='boolean')fail('INVALID_TARGET','登録先カレンダーを確認してください。');const stopping=(!consent||offlineOnly)&&(target===null||canonical(target)===canonical(state.settings.calendarTarget));if(!stopping&&state.batches.some(batch=>batch.operations.some(op=>op.status==='pending')))fail('CALENDAR_PENDING','進行中の操作を確認してから登録先を変更してください。');state.settings={calendarTarget:copy(target),calendarConsent:consent,offlineOnly};await save(state);return{state};});},
    planCalendarBatch(plan,operationId){return change(operationId,{action:'calendarPlan',plan},state=>{
      if(plan.consent!==true||!state.settings.calendarConsent||state.settings.offlineOnly)fail('CALENDAR_CONSENT','外部カレンダーへの保存内容と連携設定を確認してください。');
      if(!targetSchema.safeParse(plan.target).success||canonical(state.settings.calendarTarget)!==canonical(plan.target))fail('CALENDAR_TARGET_CHANGED','登録先が設定と一致しません。家族のカレンダーを選び直してください。');
      if(!plan.itemIds.length||plan.itemIds.length>80||new Set(plan.itemIds).size!==plan.itemIds.length||!['create','update','delete'].includes(plan.action))fail('INVALID_SELECTION','カレンダーへ反映する項目を選んでください。');
      if(plan.action!=='create'&&!plan.confirmedExternalChange)fail('EXTERNAL_CONFIRMATION','既存予定の変更・削除を確認してください。');
      const selected=plan.itemIds.map(id=>item(state,id));
      if(plan.action==='create'&&!plan.duplicateReviewed&&new Set(selected.map(entry=>entry.fingerprint)).size!==selected.length)fail('DUPLICATE_CANDIDATE','選んだ項目に同じ内容があります。重複候補を確認してください。');
      const operations:CalendarOperation[]=plan.itemIds.map(itemId=>{
        const saved=item(state,itemId),calendar=saved.calendar;expected(saved.revision,plan.expectedRevisions?.[itemId]);if(pending(state,itemId)||calendar.status==='unknown')fail('CALENDAR_UNKNOWN','前の登録結果をカレンダーで確認してから続けてください。');
        if(plan.action==='create'&&(calendar.status==='registered'||calendar.eventId))fail('CALENDAR_ALREADY_REGISTERED','登録済みの予定を新しく重複登録しません。');
        if(plan.action!=='create'&&(!calendar.eventId||!calendar.signature||calendar.target?.id!==plan.target.id||calendar.target.signature!==plan.target.signature))fail('CALENDAR_MAPPING','既存予定と登録先の一致を確認してください。');
        if(plan.action==='create'&&!plan.duplicateReviewed&&state.items.some(entry=>entry.id!==itemId&&entry.fingerprint===saved.fingerprint&&entry.calendar.status==='registered'&&entry.calendar.target?.id===plan.target.id))fail('DUPLICATE_CANDIDATE','同じ内容の予定が登録されています。重複候補を確認してください。');
        const operation:CalendarOperation={id:runtime.id(),itemId,itemRevision:saved.revision,action:plan.action,marker:calendar.marker,target:copy(plan.target),payload:plan.action==='delete'?null:calendarPayload(saved.value,plan.includeLocation,plan.includeNotes),eventId:calendar.eventId,expectedSignature:calendar.signature,status:'pending',resultEventId:null,resultSignature:null,errorCode:null};
        calendar.status='unknown';calendar.target=copy(plan.target);calendar.lastOperationId=operation.id;return operation;
      });const batch={id:runtime.id(),createdAt:runtime.now(),operations};state.batches.push(batch);return{batchId:batch.id,itemIds:plan.itemIds};
    });},
    recordCalendarHandOff(itemId,revision,operationId){return change(operationId,{action:'calendarHandOff',itemId,revision},state=>{
      if(!state.settings.calendarConsent||state.settings.offlineOnly)fail('CALENDAR_CONSENT','外部カレンダーへの保存内容と連携設定を確認してください。');
      const saved=item(state,itemId);expected(saved.revision,revision);
      if(pending(state,itemId)||saved.calendar.status==='unknown')fail('CALENDAR_UNKNOWN','前の登録結果を確認してから続けてください。');
      if(saved.calendar.status==='registered'||saved.calendar.eventId)fail('CALENDAR_ALREADY_REGISTERED','登録済みの予定を新しく重複登録しません。');
      calendarPayload(saved.value);
      saved.calendar.status='unknown';saved.calendar.target=copy(state.settings.calendarTarget);saved.calendar.lastOperationId=null;return{itemIds:[itemId]};
    });},
    settleCalendarOperation(batchId,operationId,outcome){return serial(store,async()=>{const state=await current(),batch=state.batches.find(entry=>entry.id===batchId)??fail('NOT_FOUND','操作記録が見つかりません。'),op=batch.operations.find(entry=>entry.id===operationId)??fail('NOT_FOUND','操作記録が見つかりません。');
      if(!['registered','deleted','failed','unknown'].includes(outcome.status)||outcome.errorCode&&!identity(outcome.errorCode))fail('INVALID_OUTCOME','カレンダーの結果を確認できません。');
      if(op.status!=='pending'){if(op.status===outcome.status&&op.resultEventId===(outcome.eventId??null)&&op.resultSignature===(outcome.signature??null))return{state};fail('OUTCOME_CONFLICT','既に別の結果を保存しています。予定を確認してください。');}
      const saved=item(state,op.itemId);if(saved.calendar.lastOperationId!==op.id)fail('OUTCOME_CONFLICT','古い操作の結果です。現在の予定を確認してください。');
      if(outcome.status==='registered'&&(!outcome.eventId||!outcome.signature)||outcome.status==='deleted'&&op.action!=='delete'||outcome.status==='registered'&&op.action==='delete')fail('INVALID_OUTCOME','カレンダーの保存結果を確認できません。');
      op.status=outcome.status;op.resultEventId=outcome.eventId??null;op.resultSignature=outcome.signature??null;op.errorCode=outcome.errorCode??null;
      saved.calendar.status=outcome.status==='deleted'?'not_registered':outcome.status;
      if(outcome.status==='registered'){saved.calendar.eventId=outcome.eventId!;saved.calendar.signature=outcome.signature!;}
      if(outcome.status==='deleted'){saved.calendar.eventId=null;saved.calendar.signature=null;}
      await save(state);return{state};
    });},
    reconcileCalendar(itemId,result){return serial(store,async()=>{
      const state=await current(),saved=item(state,itemId);
      if(result.confirmed!==true||!['registered','missing','unknown'].includes(result.status))fail('RECONCILE_CONFIRMATION','カレンダーで結果を確認してください。');
      if(saved.calendar.status!=='unknown')fail('RECONCILE_NOT_REQUIRED','結果不明の予定だけを確認できます。');
      if(result.status==='registered'){
        if(saved.calendar.lastOperationId===null)fail('EXTERNAL_RESULT_UNVERIFIED','外部の登録画面やファイルで保存した予定の登録先は、自動で照合できません。カレンダーで確認してください。');
        if(!result.eventId||!result.signature)fail('INVALID_OUTCOME','既存予定の照合結果を確認できません。');
        if(saved.calendar.eventId&&saved.calendar.eventId!==result.eventId)fail('CALENDAR_MAPPING','以前とは別の予定です。登録結果を確認してください。');
        if(saved.calendar.signature&&saved.calendar.signature!==result.signature&&result.reviewedExternalChange!==true)fail('CALENDAR_EXTERNAL_CHANGED','カレンダーの予定が変わっています。内容を確認してから反映してください。');
      }
      saved.calendar.status=result.status==='registered'?'registered':result.status==='missing'?'not_registered':'unknown';saved.calendar.eventId=result.status==='registered'?result.eventId!:result.status==='missing'?null:saved.calendar.eventId;saved.calendar.signature=result.status==='registered'?result.signature!:result.status==='missing'?null:saved.calendar.signature;
      for(const batch of state.batches)for(const op of batch.operations)if(op.itemId===itemId&&op.status==='pending')op.status='unknown';await save(state);return{state};
    });},
    reset(options){return serial(store,async()=>{if(options.confirmed!==true)fail('CONFIRM_RESET','削除する内容を確認してください。');const loaded=await load(),state=initial(runtime);if(loaded.status==='ready')state.pendingMediaDeletion=[...new Set([...loaded.state.pendingMediaDeletion,...loaded.state.documents.flatMap(doc=>doc.media.map(media=>media.id))])];await save(state);return{state};});},
  };
}
