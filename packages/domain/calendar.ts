import {AppError} from './errors';
import {validDate,type Action} from './actions';
export interface CalendarOptions {presentation:'original'|'all_day';confirmed_end_date:string|null;confirmed_end_at:string|null;title:string;notes:string;}
export function calendarPreview(item:Action) {
  const disabled=item.date_mode==='unknown'||item.status==='cancelled'||item.deleted_at;
  const missing=item.date_mode==='datetime'&&(!item.end_at||item.type!=='event');
  const allDay=item.date_mode==='date';
  const startDate=allDay?(item.type==='event'?item.start_date:item.due_date):null;
  return {item_id:item.id,item_version:Number(item.version),title:item.title,notes:'',all_day:allDay,
    start_date:startDate,end_date_exclusive:startDate?nextDay(item.end_date??startDate):null,
    start_at:!allDay?(item.type==='event'?item.start_at:item.due_date&&item.due_time?new Date(`${item.due_date}T${item.due_time}:00+09:00`).toISOString():null):null,
    end_at:!allDay?item.end_at??null:null,timezone:'Asia/Tokyo',location:null,
    eligible:!disabled,requires_end_confirmation:!disabled&&missing,reason:disabled?'日付未定・中止・削除された項目は出力できません。':null,
    warning:'カレンダーへの保存は、この画面では確認できません。再読込で重複する場合があります。変更・削除はカレンダー側にも反映してください。',
    suggested_title:item.title,suggested_notes:''};
}
function nextDay(date:string){if(!validDate(date))throw new AppError('INVALID_DATE');const d=new Date(date+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+1);return d.toISOString().slice(0,10);}
function utc(value:string){const d=new Date(value);if(!Number.isFinite(d.valueOf()))throw new AppError('INVALID_DATE');return d.toISOString().replaceAll('-','').replaceAll(':','').replace(/\.\d{3}/,'');}
function dateOnly(value:string){return new Date(value).toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'});}
function escapeText(value:string){return value.replaceAll('\\','\\\\').replace(/\r\n|\r|\n/g,'\\n').replaceAll(';','\\;').replaceAll(',','\\,').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'');}
export function foldLine(value:string){let output='',line='',size=0;for(const char of value){const point=char.codePointAt(0)!;const bytes=point<=0x7f?1:point<=0x7ff?2:point<=0xffff?3:4;if(size+bytes>75){output+=line+'\r\n';line=' ';size=1;}line+=char;size+=bytes;}return output+line;}
export function createIcs(item:Action,uid:string,options:CalendarOptions,now=new Date()) {
  if(!calendarPreview(item).eligible)throw new AppError('INVALID_INPUT');
  if(!/^[a-zA-Z0-9@._-]{1,160}$/.test(uid))throw new AppError('INVALID_INPUT');
  const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//SchoolFlow//P0//JA','CALSCALE:GREGORIAN','BEGIN:VEVENT',`UID:${uid}`,`DTSTAMP:${utc(now.toISOString())}`,`SEQUENCE:${Number(item.version)}`];
  if(item.date_mode==='date'||options.presentation==='all_day'){
    const start=item.type==='event'?(item.start_date??dateOnly(item.start_at)):item.due_date;
    const end=options.confirmed_end_date??item.end_date??start;
    if(!start||!validDate(start)||!validDate(end)||end<start)throw new AppError('INVALID_DATE');
    lines.push(`DTSTART;VALUE=DATE:${start.replaceAll('-','')}`,`DTEND;VALUE=DATE:${nextDay(end).replaceAll('-','')}`);
  }else{
    const start=item.type==='event'?item.start_at:`${item.due_date}T${item.due_time}:00+09:00`;
    const end=options.confirmed_end_at??item.end_at;
    if(!end||Date.parse(end)<=Date.parse(start))throw new AppError('END_CONFIRMATION_REQUIRED');
    lines.push(`DTSTART:${utc(start)}`,`DTEND:${utc(end)}`);
  }
  lines.push(`SUMMARY:${escapeText(options.title)}`,`DESCRIPTION:${escapeText(options.notes)}`,'END:VEVENT','END:VCALENDAR');
  return lines.map(foldLine).join('\r\n')+'\r\n';
}
