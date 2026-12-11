import {Directory,File,Paths} from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import type {CalendarPayload} from '../parent';
const directory=()=>new Directory(Paths.cache,'schoolflow-parent-calendar-share');
const escape=(s:string)=>s.replace(/\\/g,'\\\\').replace(/\r?\n/g,'\\n').replace(/;/g,'\\;').replace(/,/g,'\\,');
const stamp=(ms:number)=>new Date(ms).toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z');
export function calendarIcs(payload:CalendarPayload,id:string){
 const date=(ms:number)=>stamp(ms).slice(0,8);
 const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//SchoolFlow//Parent calendar//JA','BEGIN:VEVENT',`UID:${id}@schoolflow.local`,`DTSTAMP:${stamp(Date.now())}`,`SUMMARY:${escape(payload.title)}`,payload.allDay?`DTSTART;VALUE=DATE:${date(payload.startMs)}`:`DTSTART:${stamp(payload.startMs)}`,payload.allDay?`DTEND;VALUE=DATE:${date(payload.endMs)}`:`DTEND:${stamp(payload.endMs)}`];
 if(payload.locationApproved&&payload.location)lines.push(`LOCATION:${escape(payload.location)}`);if(payload.notesApproved&&payload.notes)lines.push(`DESCRIPTION:${escape(payload.notes)}`);lines.push('END:VEVENT','END:VCALENDAR');
 // Fold at UTF-8 octet boundaries (RFC5545), never inside a surrogate pair.
 return lines.map(line=>{const result:string[]=[];let part='',bytes=0;for(const ch of line){const size=unescape(encodeURIComponent(ch)).length;if(bytes+size>74){result.push(part);part=' ';bytes=1;}part+=ch;bytes+=size;}result.push(part);return result.join('\r\n');}).join('\r\n')+'\r\n';
}
export function clearCalendarShare(){const dir=directory();if(dir.exists)dir.delete();}
export async function shareCalendarFile(payload:CalendarPayload,id:string){if(!await Sharing.isAvailableAsync())throw new Error('SHARE_UNAVAILABLE');clearCalendarShare();const dir=directory();dir.create({intermediates:true,idempotent:true});const file=new File(dir,'SchoolFlow-calendar.ics');file.create();try{file.write(calendarIcs(payload,id));await Sharing.shareAsync(file.uri,{mimeType:'text/calendar',UTI:'public.calendar-event',dialogTitle:'カレンダーで開く（保存結果を確認してください）'});}finally{clearCalendarShare();}}
