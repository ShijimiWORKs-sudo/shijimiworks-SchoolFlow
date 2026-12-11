export type ParentCategory='event'|'submission'|'deadline'|'material'|'payment'|'meeting'|'notice';
export interface ParentValue {
  category:ParentCategory;title:string;date:string|null;endDate:string|null;startTime:string|null;endTime:string|null;
  amountYen:number|null;location:string;notes:string;conditions:string[];cancelled:boolean;changed:boolean;dateExpression:string;
}
export interface ParentIssue {code:string;message:string;severity:'warning'|'error'}
/** UTF-16 offsets into the exact selected page text, not a normalized copy. */
export interface ParentEvidence {pageNumber:number;start:number;end:number;excerpt:string;field:string}
export interface ParentPage {pageNumber:number;text:string;quality?:'good'|'uncertain'|'poor'}
export interface ParentCandidate {id:string;fingerprint:string;revision:number;original:ParentValue;edited:ParentValue|null;evidence:ParentEvidence[];issues:ParentIssue[];confirmedItemId:string|null}
export interface ExtractionOptions {confirmedYear?:number}
export interface ParentExtraction {readability:'readable'|'uncertain'|'unreadable';candidates:ParentCandidate[];issues:ParentIssue[]}
export interface ParentMediaRef {id:string;mime:'image/jpeg'|'image/png'|'application/pdf';pageCount:number;synthetic:boolean}
export interface ParentTextEdit {id:string;at:string;pageNumber:number;before:string;after:string}
export interface ParentCandidateEdit {id:string;at:string;candidateId:string;before:ParentValue;after:ParentValue}
export interface ParentDocument {id:string;revision:number;title:string;createdAt:string;originalState:'available'|'deleted';media:ParentMediaRef[];originalPages:ParentPage[];pages:ParentPage[];textEdits:ParentTextEdit[];candidateEdits:ParentCandidateEdit[];generation:number;extraction:ParentExtraction}
export interface CalendarTarget {id:string;title:string;accountName:string;accountType:string;owner:string;sourceId:string;sourceName:string;isLocal:boolean;signature:string}
export interface CalendarPayload {title:string;startMs:number;endMs:number;allDay:boolean;timeZone:string;location?:string;notes?:string;locationApproved:boolean;notesApproved:boolean}
export interface ParentCalendarState {status:'not_registered'|'registered'|'failed'|'unknown';target:CalendarTarget|null;eventId:string|null;marker:string;signature:string|null;lastOperationId:string|null}
export interface ParentItem {id:string;revision:number;createdAt:string;updatedAt:string;documentId:string|null;sourceCandidateId:string|null;sourceFingerprint:string|null;fingerprint:string;value:ParentValue;evidence:ParentEvidence[];edits:{at:string;before:ParentValue;after:ParentValue}[];calendar:ParentCalendarState}
export interface CalendarOperation {id:string;itemId:string;itemRevision:number;action:'create'|'update'|'delete';marker:string;target:CalendarTarget;payload:CalendarPayload|null;eventId:string|null;expectedSignature:string|null;status:'pending'|'registered'|'deleted'|'failed'|'unknown';resultEventId:string|null;resultSignature:string|null;errorCode:string|null}
export interface CalendarBatch {id:string;createdAt:string;operations:CalendarOperation[]}
export interface ParentSettings {calendarTarget:CalendarTarget|null;calendarConsent:boolean;offlineOnly:boolean}
export interface ParentReceipt {id:string;request:string;documentId:string|null;itemIds:string[];batchId:string|null}
export interface ParentState {schemaVersion:1;revision:number;updatedAt:string;documents:ParentDocument[];items:ParentItem[];batches:CalendarBatch[];receipts:ParentReceipt[];settings:ParentSettings;pendingMediaDeletion:string[];confirmedSourceKeys:string[]}
export interface StringStore {getItem(key:string):Promise<string|null>;setItem(key:string,value:string):Promise<void>;removeItem(key:string):Promise<void>}
export interface ParentRuntime {id():string;now():string}
export type ParentLoadResult={status:'ready';state:ParentState}|{status:'corrupt'|'unsupported'|'unavailable';message:string;rawPreserved:true};
export interface ParentResult {state:ParentState;documentId?:string;itemIds?:string[];batchId?:string}
export interface ParentSelection {candidateId:string;revision:number;value:ParentValue;acknowledgedIssues:string[]}
export interface CalendarPlan {itemIds:string[];expectedRevisions:Record<string,number>;target:CalendarTarget;consent:true;action:'create'|'update'|'delete';includeLocation:boolean;includeNotes:boolean;confirmedExternalChange:boolean;duplicateReviewed?:boolean}
export interface CalendarOutcome {status:'registered'|'deleted'|'failed'|'unknown';eventId?:string;signature?:string;errorCode?:string}
export interface ParentRepository {
  load():Promise<ParentLoadResult>;
  importDocument(input:{title:string;media:ParentMediaRef[];pages:ParentPage[];options?:ExtractionOptions},operationId:string):Promise<ParentResult>;
  correctText(documentId:string,pageNumber:number,text:string,expectedRevision:number,operationId:string):Promise<ParentResult>;
  reextract(documentId:string,options:ExtractionOptions,expectedRevision:number,operationId:string):Promise<ParentResult>;
  editCandidate(documentId:string,candidateId:string,value:ParentValue,expectedRevision:number,operationId:string):Promise<ParentResult>;
  confirm(documentId:string,selections:ParentSelection[],expectedRevision:number,operationId:string):Promise<ParentResult>;
  createManual(value:ParentValue,operationId:string):Promise<ParentResult>;
  updateItem(itemId:string,value:ParentValue,expectedRevision:number,operationId:string):Promise<ParentResult>;
  deleteOriginals(documentId:string,operationId:string):Promise<ParentResult>;
  completeMediaDeletion(mediaIds:string[]):Promise<ParentResult>;
  deleteItem(itemId:string,expectedRevision:number,operationId:string):Promise<ParentResult>;
  setCalendarSettings(target:CalendarTarget|null,consent:boolean,offlineOnly:boolean):Promise<ParentResult>;
  planCalendarBatch(plan:CalendarPlan,operationId:string):Promise<ParentResult>;
  recordCalendarHandOff(itemId:string,expectedRevision:number,operationId:string):Promise<ParentResult>;
  settleCalendarOperation(batchId:string,operationId:string,outcome:CalendarOutcome):Promise<ParentResult>;
  reconcileCalendar(itemId:string,result:{status:'registered'|'missing'|'unknown';confirmed:true;eventId?:string;signature?:string;reviewedExternalChange?:boolean}):Promise<ParentResult>;
  reset(options:{confirmed:true}):Promise<ParentResult>;
}
