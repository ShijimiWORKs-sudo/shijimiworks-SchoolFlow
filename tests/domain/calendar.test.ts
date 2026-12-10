import test from 'node:test';
import assert from 'node:assert/strict';
import {createIcs,foldLine,calendarPreview} from '../../packages/domain/calendar';
import {validDate,validateAction,suggestedAction} from '../../packages/domain/actions';
const item={type:'event',date_mode:'date',start_date:'2026-12-31',end_date:'2027-01-02',version:3,status:'open',title:'行事'};
const options={presentation:'original' as const,confirmed_end_date:null,confirmed_end_at:null,title:'行事,確認;\\\nBEGIN:ATTACK',notes:'日本語😀'.repeat(40)};
test('AT-07/21 all-day inclusive range remains date-only and ICS escaped',()=>{
 const ics=createIcs(item,'opaque@schoolflow',options,new Date('2026-12-10T00:00:00Z'));
 assert.match(ics,/DTSTART;VALUE=DATE:20261231/);assert.match(ics,/DTEND;VALUE=DATE:20270103/);
 assert.ok(!ics.includes('23:59'));assert.ok(!ics.includes('\r\nBEGIN:ATTACK'));
 for(const line of ics.split('\r\n'))assert.ok(Buffer.byteLength(line)<=75);
 assert.ok(ics.replace(/\r\n /g,'').includes('日本語😀'.repeat(40)));
});
test('AT-21 datetime end must be user confirmed, UTC and stable UID',()=>{
 const timed={...item,date_mode:'datetime',start_date:null,end_date:null,start_at:'2026-12-10T09:00:00+09:00',end_at:null};
 assert.equal(calendarPreview(timed).requires_end_confirmation,true);
 assert.throws(()=>createIcs(timed,'stable',options));
 assert.match(createIcs(timed,'stable',{...options,confirmed_end_at:'2026-12-10T10:00:00+09:00'}),/DTSTART:20261210T000000Z/);
 assert.match(createIcs(timed,'stable',{...options,presentation:'all_day'}),/DTSTART;VALUE=DATE:20261210/);
});
test('BR-03 unknown/cancelled cannot be exported',()=>{
 assert.throws(()=>createIcs({...item,date_mode:'unknown'},'x',options));
 assert.throws(()=>createIcs({...item,status:'cancelled'},'x',options));
});
test('AT-05/06 calendar validation rejects impossible date and never rolls it',()=>{
 assert.equal(validDate('2026-02-30'),false);assert.equal(validDate('2024-02-29'),true);
 const action=suggestedAction({type:'task',title:'提出',date_mode:'unknown',date_expression:'2月30日'});
 assert.throws(()=>validateAction(action));
 action.acknowledgements={date_unknown:true,scope_unassigned:true};
 assert.equal(validateAction(action).date_expression,'2月30日');
 assert.throws(()=>validateAction({...action,due_date:'2026-02-30'}));
});
test('UTF8 folding does not split multibyte characters',()=>assert.equal(foldLine('😀'.repeat(50)).replace(/\r\n /g,''),'😀'.repeat(50)));
