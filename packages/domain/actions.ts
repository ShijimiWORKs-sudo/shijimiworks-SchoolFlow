import {AppError} from './errors';
export type Action = Record<string,any>;
export function validDate(value:string):boolean {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const [y,m,d]=value.split('-').map(Number);
  const date=new Date(value+'T00:00:00Z');
  return y>=1&&y<=9999&&date.getUTCFullYear()===y&&date.getUTCMonth()===m-1&&date.getUTCDate()===d;
}
export function validateAction(value:Action):Action {
  if(value.scope==='children'||value.child_ids?.length||value.assignee_id||value.checklist?.length)throw new AppError('P1_FEATURE',422);
  const dates=['due_date','start_date','end_date','required_on','prepare_on'];
  for(const field of dates)if(value[field]&&!validDate(value[field]))throw new AppError('INVALID_DATE');
  if(value.date_mode==='unknown'){
    if(!value.acknowledgements?.date_unknown || [...dates,'due_time','start_at','end_at'].some(k=>value[k]!=null))throw new AppError('INVALID_INPUT');
  }
  if(value.scope==='unassigned'&&!value.acknowledgements?.scope_unassigned)throw new AppError('INVALID_INPUT');
  if(value.condition_text&&!value.acknowledgements?.conditional_item)throw new AppError('INVALID_INPUT');
  if(value.type==='payment'&&(value.amount_jpy==null||value.amount_basis==='unknown')&&!value.acknowledgements?.amount_unknown)throw new AppError('INVALID_INPUT');
  if(value.type==='event'&&value.date_mode==='date'&&(!value.start_date||value.start_at||value.end_at))throw new AppError('INVALID_INPUT');
  if(value.type==='event'&&value.date_mode==='datetime'&&(!value.start_at||value.start_date||value.end_date))throw new AppError('INVALID_INPUT');
  if(value.end_date&&value.end_date<value.start_date||value.end_at&&Date.parse(value.end_at)<Date.parse(value.start_at))throw new AppError('INVALID_DATE');
  if(value.date_mode==='date'&&(value.due_time||value.start_at||value.end_at))throw new AppError('INVALID_INPUT');
  if(value.type!=='event'&&value.date_mode!=='unknown'&&!value.due_date)throw new AppError('INVALID_INPUT');
  if(value.type==='material'){
    if(value.date_mode!=='unknown'&&!value.required_on&&!value.prepare_on)throw new AppError('INVALID_INPUT');
    if(value.due_date!==(value.prepare_on??value.required_on))throw new AppError('INVALID_INPUT');
    if(value.prepare_on&&value.required_on&&value.prepare_on>value.required_on&&!value.acknowledgements?.prepare_after_required)throw new AppError('INVALID_INPUT');
  }
  return {...value,acknowledged_issues:Object.keys(value.acknowledgements??{}).filter(k=>value.acknowledgements[k]===true)};
}
export function suggestedAction(payload:Action):Action {
  return {
    type:payload.type,title:payload.title??'',description:payload.description??'',scope:'unassigned',child_ids:[],assignee_id:null,status:'open',
    date_mode:payload.date_mode??'unknown',due_date:payload.due_date??null,due_time:payload.due_time??null,
    start_date:payload.start_date??null,end_date:payload.end_date??null,start_at:payload.start_at??null,end_at:payload.end_at??null,
    timezone:'Asia/Tokyo',required_on:payload.required_on??null,prepare_on:payload.prepare_on??null,
    date_expression:payload.date_expression??'',condition_text:payload.condition_text??'',amount_jpy:payload.amount_jpy??null,
    amount_basis:payload.amount_basis??'not_applicable',payment_method_note:payload.payment_method_note??'',checklist:[],acknowledgements:{}
  };
}
