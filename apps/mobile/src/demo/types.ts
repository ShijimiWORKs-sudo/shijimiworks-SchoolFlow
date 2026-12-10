import type {Action} from '../../../../packages/domain/actions';
import type {CalendarOptions} from '../../../../packages/domain/calendar';

export type DemoAction=Action;
export interface DemoEvidence {page_number:number;field:string;excerpt:string;block_keys:string[];}
export interface DemoIssue {code:string;message:string;severity:'warning'|'error';field?:string;}
export type SampleCandidate=Action & {id:string;evidence:DemoEvidence[];issues:DemoIssue[];evidence_verified:boolean};
export interface DemoSample {
  id:string;title:string;format:'PNG'|'JPEG'|'PDF';
  pages:{pageNumber:number;evidenceText:string;candidates:SampleCandidate[]}[];
}
export interface DemoCandidate {
  id:string;version:number;original:Action;edited:Action|null;evidence:DemoEvidence[];issues:DemoIssue[];confirmedItemId:string|null;
}
export interface DemoDocument {
  id:string;version:number;sampleId:string;title:string;format:DemoSample['format'];createdAt:string;
  originalState:'available'|'deleted';pages:{pageNumber:number;evidenceText:string}[];candidates:DemoCandidate[];
}
export interface DemoItem {
  id:string;version:number;value:Action;sourceDocumentId:string|null;sourceCandidateId:string|null;sourceSampleId:string|null;
  originalState:'available'|'deleted'|'none';evidence:DemoEvidence[];createdAt:string;updatedAt:string;calendarUid:string;
}
export interface DemoMutationResult {state:DemoState;documentId?:string;itemIds?:string[];}
export interface DemoReceipt {operationId:string;request:string;documentId?:string;itemIds?:string[];}
export interface DemoState {
  schemaVersion:2;revision:number;updatedAt:string;documents:DemoDocument[];items:DemoItem[];receipts:DemoReceipt[];
}
export type DemoLoadResult=
  | {status:'ready';state:DemoState;migrated:boolean}
  | {status:'corrupt'|'unsupported'|'unavailable';message:string;rawPreserved:true};
/** Inject expo-sqlite/kv-store at the UI boundary. This module never imports native or server code. */
export interface StringStore {
  getItem(key:string):Promise<string|null>;
  setItem(key:string,value:string):Promise<void>;
  removeItem(key:string):Promise<void>;
}
export interface DemoRuntime {id():string;now():string;}
export interface DemoSelection {candidateId:string;version:number;value:Action;}
export interface DemoCalendarResult {itemId:string;icsText:string;filename:string;warning:string;}
export interface DemoRepository {
  load():Promise<DemoLoadResult>;
  importSample(sample:DemoSample,operationId:string):Promise<DemoMutationResult>;
  updateCandidate(documentId:string,candidateId:string,value:Action,expectedVersion:number,operationId:string):Promise<DemoMutationResult>;
  confirm(documentId:string,selections:DemoSelection[],expectedDocumentVersion:number,operationId:string):Promise<DemoMutationResult>;
  createManual(value:Action,operationId:string):Promise<DemoMutationResult>;
  deleteDocument(documentId:string,mode:'original'|'with_items',operationId:string):Promise<DemoMutationResult>;
  deleteItem(itemId:string,operationId:string):Promise<DemoMutationResult>;
  reset(options:{confirmed:true}):Promise<DemoMutationResult>;
  exportIcs(itemId:string,options:CalendarOptions):Promise<DemoCalendarResult>;
}
