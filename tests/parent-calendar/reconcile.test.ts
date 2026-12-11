import test from 'node:test';
import assert from 'node:assert/strict';
import {checkCalendarRegistration} from '../../apps/mobile/src/parent-ui/calendar-check';
import type {SchoolFlowCalendarBridge,CalendarEvent} from '../../apps/mobile/modules/schoolflow-calendar/types';
import type {ParentState,ParentItem,CalendarOperation} from '../../apps/mobile/src/parent/types';
const target={id:'7',title:'合成テスト',accountName:'LOCAL',accountType:'LOCAL',owner:'LOCAL',sourceId:'local',sourceName:'端末',isLocal:true,signature:'target-signature'};
const payload={title:'確認時の名前',startMs:Date.UTC(2027,0,22),endMs:Date.UTC(2027,0,23),allDay:true,timeZone:'UTC',locationApproved:true,notesApproved:true,location:'確認した場所',notes:'確認した補足'};
const operation:CalendarOperation={id:'operation',itemId:'item',itemRevision:1,action:'create',marker:'marker',target,payload,eventId:null,expectedSignature:null,status:'unknown',resultEventId:null,resultSignature:null,errorCode:null};
const item:ParentItem={id:'item',revision:2,createdAt:'2026-12-11',updatedAt:'2026-12-11',documentId:null,sourceCandidateId:null,sourceFingerprint:null,fingerprint:'f',value:{category:'event',title:'後で修正した名前',date:'2027-01-23',endDate:null,startTime:null,endTime:null,amountYen:null,location:'後の場所',notes:'後の補足',conditions:[],cancelled:false,changed:false,dateExpression:''},evidence:[],edits:[],calendar:{status:'unknown',target,eventId:null,marker:'marker',signature:null,lastOperationId:'operation'}};
const state:ParentState={schemaVersion:1,revision:1,updatedAt:'2026-12-11',documents:[],items:[item],batches:[{id:'batch',createdAt:'2026-12-11',operations:[operation]}],receipts:[],settings:{calendarTarget:target,calendarConsent:true,offlineOnly:false},pendingMediaDeletion:[],confirmedSourceKeys:[]};
const event:CalendarEvent={eventId:'11',calendarId:'7',title:payload.title,startMs:payload.startMs,endMs:payload.endMs,allDay:true,signature:'original-signature',marker:'marker',appOwned:true};
type Api=Pick<SchoolFlowCalendarBridge,'listCalendars'|'verifyEvent'|'findDuplicates'>;
const api=(overrides:Partial<Api>={}):Api=>({listCalendars:async()=>[target],verifyEvent:async()=>({status:'verified',event}),findDuplicates:async()=>[event],...overrides});
test('unknown create verifies original approved optional payload, not later edited item values',async()=>{
  let checked=false;
  const result=await checkCalendarRegistration(api({findDuplicates:async request=>{assert.equal(request.title,payload.title);return[event];},verifyEvent:async request=>{assert.deepEqual(request.expectedPayload,payload);checked=true;return{status:'verified',event};}}),state,item);
  assert.equal(checked,true);assert.equal(result.status,'registered');
});
test('known event signature changes never become a new baseline',async()=>{
  const known={...item,calendar:{...item.calendar,eventId:event.eventId,signature:'before-external-edit'}};
  assert.equal((await checkCalendarRegistration(api(),state,known)).status,'unknown');
  assert.equal(known.calendar.signature,'before-external-edit');
});
test('changed destination stops before any event query',async()=>{
  const result=await checkCalendarRegistration(api({listCalendars:async()=>[{...target,signature:'changed'}],verifyEvent:async()=>{throw Error('must not query');},findDuplicates:async()=>{throw Error('must not query');}}),state,item);
  assert.equal(result.status,'unknown');
});
test('matching title without the own marker cannot be adopted',async()=>{
  const result=await checkCalendarRegistration(api({findDuplicates:async()=>[{...event,appOwned:false,marker:null}],verifyEvent:async()=>{throw Error('must not adopt');}}),state,item);
  assert.equal(result.status,'unknown');
});
test('native payload conflict, no pending receipt, and missing event never produce registered',async()=>{
  assert.equal((await checkCalendarRegistration(api({verifyEvent:async()=>({status:'conflict'})}),state,item)).status,'unknown');
  assert.equal((await checkCalendarRegistration(api(),{...state,batches:[]},item)).status,'unknown');
  assert.equal((await checkCalendarRegistration(api({findDuplicates:async()=>[]}),state,item)).status,'missing');
  assert.equal(item.calendar.eventId,null);
});
