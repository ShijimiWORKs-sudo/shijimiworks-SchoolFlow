import type {CalendarPayload} from '../parent';
const escape = (s: string) => s.replace(/\\/g, '\\\\').replace(/\r\n|\r|\n/g, '\\n').replace(/;/g, '\\;').replace(/,/g, '\\,');
const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
export function calendarIcs(payload: CalendarPayload, id: string) {
  if(!/^[a-zA-Z0-9-]{1,80}$/.test(id))throw new Error('INVALID_CALENDAR_ID');
  const date = (ms: number) => stamp(ms).slice(0, 8);
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//SchoolFlow//Parent calendar//JA', 'BEGIN:VEVENT', `UID:${id}@schoolflow.local`, `DTSTAMP:${stamp(Date.now())}`, `SUMMARY:${escape(payload.title)}`, payload.allDay ? `DTSTART;VALUE=DATE:${date(payload.startMs)}` : `DTSTART:${stamp(payload.startMs)}`, payload.allDay ? `DTEND;VALUE=DATE:${date(payload.endMs)}` : `DTEND:${stamp(payload.endMs)}`];
  if (payload.locationApproved && payload.location) lines.push(`LOCATION:${escape(payload.location)}`); if (payload.notesApproved && payload.notes) lines.push(`DESCRIPTION:${escape(payload.notes)}`); lines.push('END:VEVENT', 'END:VCALENDAR');
  // Fold at UTF-8 octet boundaries (RFC5545), never inside a surrogate pair.
  return lines.map(line => { const result: string[] = []; let part = '', bytes = 0; for (const ch of line) { const cp=ch.codePointAt(0)!;const size=cp<=0x7f?1:cp<=0x7ff?2:cp<=0xffff?3:4; if (bytes + size > 74) { result.push(part); part = ' '; bytes = 1; } part += ch; bytes += size; } result.push(part); return result.join('\r\n'); }).join('\r\n') + '\r\n';
}
