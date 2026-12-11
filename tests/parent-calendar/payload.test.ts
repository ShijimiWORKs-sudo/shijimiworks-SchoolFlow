import test from "node:test";
import assert from "node:assert/strict";
import {approvedCalendarPayload, normalizeCalendarTitle, DAY_MS} from "../../apps/mobile/modules/schoolflow-calendar/payload";
import type {CalendarPayload} from "../../apps/mobile/modules/schoolflow-calendar/types";

const day: CalendarPayload = {title:"授業参観",startMs:Date.UTC(2027,0,22),endMs:Date.UTC(2027,0,23),allDay:true,timeZone:"UTC"};

test("approved payload never forwards document/evidence/children or unapproved notes",()=>{
  const value = {...day, documentText:"原文全文を送らない", childName:"架空児童", sourceUri:"file:///private/print.pdf", notes:"未承認の説明",location:"未承認の場所"};
  const result = approvedCalendarPayload(value);
  assert.deepEqual(result,day);
  assert.equal(JSON.stringify(result).includes("原文"),false);
});
test("location and notes require separate explicit opt-in; output is a detached copy",()=>{
  const value = {...day,location:" 体育館 ",locationApproved:true,notes:"架空の補足\n本人確認済み",notesApproved:false};
  const result = approvedCalendarPayload(value);
  assert.equal(result.location,"体育館"); assert.equal(result.notes,undefined);
  value.title="変更後"; assert.equal(result.title,"授業参観");
  assert.equal(approvedCalendarPayload({...day,notes:"確認済み",notesApproved:true}).notes,"確認済み");
});
test("all-day uses UTC civil dates and an exclusive next-day end",()=>{
  assert.equal(approvedCalendarPayload(day).endMs-day.startMs,DAY_MS);
  assert.throws(()=>approvedCalendarPayload({...day,endMs:day.startMs}),/INVALID_PAYLOAD/);
  assert.throws(()=>approvedCalendarPayload({...day,startMs:day.startMs-9*3600000}),/INVALID_ALL_DAY/);
  assert.throws(()=>approvedCalendarPayload({...day,timeZone:"Asia/Tokyo"}),/INVALID_ALL_DAY/);
});
test("timed payload retains explicit zone and rejects invalid durations/numeric values",()=>{
  const value = {...day,allDay:false,timeZone:"Asia/Tokyo",startMs:Date.parse("2027-01-22T14:00:00+09:00"),endMs:Date.parse("2027-01-22T15:00:00+09:00")};
  assert.equal(approvedCalendarPayload(value).startMs,Date.UTC(2027,0,22,5));
  for (const bad of [NaN,Infinity,0,day.startMs+0.1]) assert.throws(()=>approvedCalendarPayload({...day,startMs:bad}));
  assert.throws(()=>approvedCalendarPayload({...day,endMs:day.startMs+DAY_MS*367}));
  assert.throws(()=>approvedCalendarPayload({...value,timeZone:"Not/A_Timezone"}),/TIME_ZONE/);
});
test("bounded title and optional fields reject controls and oversized payloads",()=>{
  assert.throws(()=>approvedCalendarPayload({...day,title:"\n"}));
  assert.throws(()=>approvedCalendarPayload({...day,title:"a".repeat(121)}));
  assert.throws(()=>approvedCalendarPayload({...day,title:"参観\u0000"}));
  assert.throws(()=>approvedCalendarPayload({...day,location:"a".repeat(201),locationApproved:true}));
  assert.throws(()=>approvedCalendarPayload({...day,notes:"a".repeat(1001),notesApproved:true}));
  assert.throws(()=>approvedCalendarPayload({...day,notes:"\u0000",notesApproved:true}));
});
test("duplicate-title comparison folds width/case/whitespace without interpreting contents",()=>{
  assert.equal(normalizeCalendarTitle(" ＡＢＣ　参観 "),normalizeCalendarTitle("abc 参観"));
  assert.notEqual(normalizeCalendarTitle("参観会"),normalizeCalendarTitle("運動会"));
});
