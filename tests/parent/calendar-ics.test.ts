import {test} from 'node:test';
import assert from 'node:assert/strict';
import {calendarIcs} from '../../apps/mobile/src/parent-ui/calendar-ics';
import type {CalendarPayload} from '../../apps/mobile/src/parent';
const payload:CalendarPayload={title:'授業参観',startMs:Date.parse('2027-01-22T00:00:00Z'),endMs:Date.parse('2027-01-23T00:00:00Z'),allDay:true,timeZone:'UTC',locationApproved:false,notesApproved:false};
test('ICS carries an exclusive all-day end and no unapproved notes or location',()=>{
 const text=calendarIcs({...payload,notes:'do not share',location:'private'},'abc-123');
 assert.ok(text.includes('DTSTART;VALUE=DATE:20270122\r\n'));assert.ok(text.includes('DTEND;VALUE=DATE:20270123\r\n'));
 assert.ok(!text.includes('DESCRIPTION:'));assert.ok(!text.includes('LOCATION:'));
});
test('ICS escapes all line endings and delimiter injection and rejects injected identifiers',()=>{
 const text=calendarIcs({...payload,title:'行事\rBEGIN:VEVENT\n; ,\\',notes:'a\r\nb',notesApproved:true},'abc');
 assert.equal(text.split('\r\n').filter(line=>line==='BEGIN:VEVENT').length,1);
 assert.ok(text.includes('DESCRIPTION:a\\nb'));
 assert.throws(()=>calendarIcs(payload,'abc\r\nBEGIN:VEVENT'));
});
test('ICS folds long Japanese and supplementary characters within 75 UTF8 bytes without splitting them',()=>{
 const title='学校行事🌼'.repeat(70);const text=calendarIcs({...payload,title},'abc');
 for(const line of text.split('\r\n'))assert.ok(Buffer.byteLength(line,'utf8')<=75);
 assert.ok(text.replace(/\r\n /g,'').includes('SUMMARY:'+title));assert.ok(!text.includes('\ufffd'));
});
