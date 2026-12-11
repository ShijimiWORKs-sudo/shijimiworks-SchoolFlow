import {z} from 'zod';
import {validDate} from '../../../../packages/domain/actions';
import type {ParentState,ParentValue} from './types';
const text=(max:number)=>z.string().max(max);
const id=z.string().min(1).max(160).regex(/^[A-Za-z0-9_.:-]+$/);
const rev=z.number().int().positive();
const timestamp=z.string().datetime({offset:true});
const day=z.string().refine(validDate).nullable();
const time=z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).nullable();
export const valueSchema=z.object({category:z.enum(['event','submission','deadline','material','payment','meeting','notice']),title:text(120),date:day,endDate:day,startTime:time,endTime:time,amountYen:z.number().int().min(0).max(1_000_000_000).nullable(),location:text(300),notes:text(4000),conditions:z.array(text(2000)).max(20),cancelled:z.boolean(),changed:z.boolean(),dateExpression:text(500)}).strict();
export const targetSchema=z.object({id:text(200).min(1),title:text(300),accountName:text(300),accountType:text(200),owner:text(300),sourceId:text(200),sourceName:text(300),isLocal:z.boolean(),signature:text(300).min(1)}).strict();
const issueSchema=z.object({code:id,message:text(500),severity:z.enum(['warning','error'])}).strict();
const evidenceSchema=z.object({pageNumber:z.number().int().min(1).max(50),start:z.number().int().min(0),end:z.number().int().min(1),excerpt:text(60_000),field:text(80)}).strict().refine(value=>value.end>value.start&&value.end-value.start===value.excerpt.length);
export const pageSchema=z.object({pageNumber:z.number().int().min(1).max(50),text:text(60_000),quality:z.enum(['good','uncertain','poor']).optional()}).strict();
export const mediaSchema=z.object({id,mime:z.enum(['image/jpeg','image/png','application/pdf']),pageCount:z.number().int().min(1).max(50),synthetic:z.boolean()}).strict();
const candidateSchema=z.object({id,fingerprint:id,revision:rev,original:valueSchema,edited:valueSchema.nullable(),evidence:z.array(evidenceSchema).max(30),issues:z.array(issueSchema).max(30),confirmedItemId:id.nullable()}).strict();
const extractionSchema=z.object({readability:z.enum(['readable','uncertain','unreadable']),candidates:z.array(candidateSchema).max(80),issues:z.array(issueSchema).max(30)}).strict();
const documentSchema=z.object({id,revision:rev,title:text(120),createdAt:timestamp,originalState:z.enum(['available','deleted']),media:z.array(mediaSchema).max(5),originalPages:z.array(pageSchema).max(5),pages:z.array(pageSchema).max(5),textEdits:z.array(z.object({id,at:timestamp,pageNumber:z.number().int().min(1).max(50),before:text(60_000),after:text(60_000)}).strict()).max(200),candidateEdits:z.array(z.object({id,at:timestamp,candidateId:id,before:valueSchema,after:valueSchema}).strict()).max(500),generation:rev,extraction:extractionSchema}).strict();
const calendarSchema=z.object({status:z.enum(['not_registered','registered','failed','unknown']),target:targetSchema.nullable(),eventId:text(200).nullable(),marker:id,signature:text(300).nullable(),lastOperationId:id.nullable()}).strict();
const itemSchema=z.object({id,revision:rev,createdAt:timestamp,updatedAt:timestamp,documentId:id.nullable(),sourceCandidateId:id.nullable(),sourceFingerprint:id.nullable(),fingerprint:id,value:valueSchema,evidence:z.array(evidenceSchema).max(30),edits:z.array(z.object({at:timestamp,before:valueSchema,after:valueSchema}).strict()).max(100),calendar:calendarSchema}).strict();
export const payloadSchema=z.object({title:text(120).min(1),startMs:z.number().int(),endMs:z.number().int(),allDay:z.boolean(),timeZone:z.enum(['UTC','Asia/Tokyo']),location:text(300).optional(),notes:text(4000).optional(),locationApproved:z.boolean(),notesApproved:z.boolean()}).strict().refine(value=>value.endMs>value.startMs&&Number.isFinite(new Date(value.startMs).valueOf())&&Number.isFinite(new Date(value.endMs).valueOf())&&(!value.location||value.locationApproved)&&(!value.notes||value.notesApproved));
const operationSchema=z.object({id,itemId:id,itemRevision:rev,action:z.enum(['create','update','delete']),marker:id,target:targetSchema,payload:payloadSchema.nullable(),eventId:text(200).nullable(),expectedSignature:text(300).nullable(),status:z.enum(['pending','registered','deleted','failed','unknown']),resultEventId:text(200).nullable(),resultSignature:text(300).nullable(),errorCode:id.nullable()}).strict();
const stateSchema=z.object({schemaVersion:z.literal(1),revision:z.number().int().min(0),updatedAt:timestamp,documents:z.array(documentSchema).max(150),items:z.array(itemSchema).max(1000),batches:z.array(z.object({id,createdAt:timestamp,operations:z.array(operationSchema).min(1).max(80)}).strict()).max(300),receipts:z.array(z.object({id,request:text(64).regex(/^[a-f0-9]{64}$/),documentId:id.nullable(),itemIds:z.array(id).max(80),batchId:id.nullable()}).strict()).max(1000),settings:z.object({calendarTarget:targetSchema.nullable(),calendarConsent:z.boolean(),offlineOnly:z.boolean()}).strict(),pendingMediaDeletion:z.array(id).max(1000),confirmedSourceKeys:z.array(text(400)).max(5000)}).strict();
export function validValue(value:unknown,confirmed=false):value is ParentValue{
  if(!valueSchema.safeParse(value).success)return false;const v=value as ParentValue;
  if(confirmed&&!v.title.trim())return false;
  if(v.endDate&&(!v.date||v.endDate<v.date))return false;
  if(v.endTime&&!v.startTime)return false;
  if(v.startTime&&v.endTime&&(!v.endDate||v.endDate===v.date)&&v.endTime<=v.startTime)return false;
  return true;
}
export function parseState(value:unknown):ParentState|null{
  const parsed=stateSchema.safeParse(value);if(!parsed.success)return null;const s=parsed.data as ParentState;
  const unique=(entries:{id:string}[])=>new Set(entries.map(entry=>entry.id)).size===entries.length;
  if(!unique(s.documents)||!unique(s.items)||!unique(s.batches)||!unique(s.receipts)||new Set(s.pendingMediaDeletion).size!==s.pendingMediaDeletion.length||new Set(s.confirmedSourceKeys).size!==s.confirmedSourceKeys.length||!unique(s.documents.flatMap(doc=>doc.media))||new Set(s.items.map(item=>item.calendar.marker)).size!==s.items.length||!unique(s.batches.flatMap(batch=>batch.operations)))return null;
  for(const doc of s.documents){
    if(!unique(doc.extraction.candidates)||new Set(doc.pages.map(p=>p.pageNumber)).size!==doc.pages.length||new Set(doc.originalPages.map(p=>p.pageNumber)).size!==doc.originalPages.length)return null;
    if(doc.originalState==='deleted'&&(doc.media.length||doc.pages.length||doc.originalPages.length||doc.textEdits.length||doc.candidateEdits.length||doc.extraction.candidates.length))return null;
    if(doc.originalState==='available'&&(!doc.media.length||!doc.pages.length||doc.media.some(media=>s.pendingMediaDeletion.includes(media.id))||doc.pages.some(page=>page.pageNumber>doc.media.reduce((count,media)=>count+media.pageCount,0))))return null;
    for(const candidate of doc.extraction.candidates){
      for(const ref of candidate.evidence){const page=doc.pages.find(p=>p.pageNumber===ref.pageNumber);if(!page||page.text.slice(ref.start,ref.end)!==ref.excerpt)return null;}
      if(candidate.confirmedItemId&&!s.items.some(item=>item.id===candidate.confirmedItemId)&&!s.confirmedSourceKeys.includes(doc.id+':'+candidate.fingerprint))return null;
    }
  }
  for(const item of s.items){
    if(!validValue(item.value,true)||item.documentId&&!s.documents.some(doc=>doc.id===item.documentId))return null;
    if(item.calendar.status==='registered'&&(!item.calendar.eventId||!item.calendar.target||!item.calendar.signature))return null;
    if(item.calendar.lastOperationId&&!s.batches.some(batch=>batch.operations.some(operation=>operation.id===item.calendar.lastOperationId&&operation.itemId===item.id)))return null;
    if((item.documentId===null)!==(item.sourceCandidateId===null)||(item.documentId===null)!==(item.sourceFingerprint===null))return null;
  }
  for(const batch of s.batches)for(const operation of batch.operations){
    const item=s.items.find(item=>item.id===operation.itemId);if(!item)return null;
    if(operation.status==='pending'&&(item.calendar.status!=='unknown'||item.calendar.lastOperationId!==operation.id||operation.itemRevision!==item.revision))return null;
    if(operation.status==='registered'&&(!operation.resultEventId||!operation.resultSignature)||operation.status==='deleted'&&operation.action!=='delete')return null;
    if(operation.action!=='delete'&&!operation.payload)return null;
    if(operation.action!=='create'&&(!operation.eventId||!operation.expectedSignature))return null;
  }
  return s;
}
