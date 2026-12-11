import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {extractSchoolText,calendarPayload,emptyParentValue} from '../../apps/mobile/src/parent';
import {digestText} from '../../apps/mobile/src/parent/digest';
const extract=(text:string,confirmedYear?:number)=>extractSchoolText([{pageNumber:1,text}],{confirmedYear});

test('Japanese notice extracts distinct actions, times, venue, amount and exact page evidence',()=>{
  const pages=[{pageNumber:2,text:'令和9年1月22日(金)\n授業参観のお知らせ\n日時：1月22日(金) 午後1時30分から午後2時30分\n場所：第2校舎 体育館\n参加票の提出期限：1月15日(金)\n教材費の支払期限：1月20日(水) 1,250円\n当日の持ち物：上履き、水筒\n集合：1月22日(金) 午後1時\n受付締切：1月21日(木)\n雨天の場合は上履きを袋に入れてください。'}];
  const result=extractSchoolText(pages);
  assert.deepEqual(new Set(result.candidates.map(c=>c.original.category)),new Set(['event','submission','payment','material','meeting','deadline','notice']));
  const event=result.candidates.find(c=>c.original.category==='event')!;
  assert.equal(event.original.title,'授業参観');assert.equal(event.original.date,'2027-01-22');assert.equal(event.original.startTime,'13:30');assert.equal(event.original.endTime,'14:30');assert.equal(event.original.location,'第2校舎 体育館');
  assert.equal(result.candidates.find(c=>c.original.category==='payment')!.original.amountYen,1250);
  const material=result.candidates.find(c=>c.original.category==='material')!;assert.equal(material.original.date,'2027-01-22');assert.ok(material.issues.some(i=>i.code==='RELATIVE_DATE'));
  assert.ok(result.candidates.find(c=>c.original.category==='notice')!.issues.some(i=>i.code==='CONDITIONAL'));
  for(const c of result.candidates)for(const ref of c.evidence){assert.equal(ref.pageNumber,2);assert.equal(pages[0].text.slice(ref.start,ref.end),ref.excerpt);}
});

test('Gregorian, fullwidth, era dates and date ranges are deterministic',()=>{
  for(const text of ['遠足 ２０２７年５月２０日(木)','遠足 令和九年五月二十日(木)','遠足 2027/5/20(木)'])assert.equal(extract(text).candidates[0].original.date,'2027-05-20');
  const range=extract('修学旅行 2027年5月20日(木)から5月22日(土)まで').candidates[0];assert.equal(range.original.date,'2027-05-20');assert.equal(range.original.endDate,'2027-05-22');
  assert.equal(extract('令和9年\n運動会 5月20日(木)').candidates[0].original.date,'2027-05-20');
  assert.equal(extract('平成31年4月30日(火) 遠足のお知らせ').candidates[0].original.date,'2019-04-30');
});

test('unknown year, fiscal year, conflicting years and relative dates never use the current clock',()=>{
  for(const text of ['運動会 5月20日(木)','令和9年度\n運動会 1月20日(木)','2026年12月20日\n2027年1月10日\n提出期限 1月15日','明日が参加票の提出期限です'])assert.equal(extract(text).candidates.at(-1)!.original.date,null,text);
  assert.equal(extract('運動会 5月20日(木)',2027).candidates[0].original.date,'2027-05-20');
  const ambiguity=extract('遠足 2027年5月20日\n運動会 2027年6月10日\n当日の持ち物は水筒です');assert.equal(ambiguity.candidates.at(-1)!.original.date,null);
  assert.throws(()=>extract('運動会 5月20日',0),/INVALID_YEAR/);
});

test('weekday, impossible dates, era boundaries and ambiguous time stay visible for correction',()=>{
  const wrong=extract('授業参観 2027年1月22日(月) 午後1時から午後2時').candidates[0];assert.ok(wrong.issues.some(i=>i.code==='WEEKDAY_MISMATCH'&&i.severity==='error'));
  for(const date of ['2027年2月29日','令和元年4月30日','平成31年5月1日','2月30日']){const c=extract(`学校行事 ${date}`).candidates[0];assert.equal(c.original.date,null);assert.ok(c.issues.some(i=>i.code==='INVALID_DATE'),date);}
  assert.ok(extract('遠足 2027年5月20日 9時集合').candidates[0].issues.some(i=>i.code==='AM_PM_UNKNOWN'));
  assert.ok(extract('授業参観 2027年5月20日 25:00から26:00').candidates[0].issues.some(i=>i.code==='INVALID_TIME'));
});

test('same sentence event and submission deadline split and retain source offsets',()=>{
  const result=extract('遠足 2027年5月20日 提出期限：2027年5月10日');assert.equal(result.candidates.length,2);assert.deepEqual(result.candidates.map(c=>[c.original.category,c.original.date]),[['event','2027-05-20'],['submission','2027-05-10']]);
  assert.equal(extract('遠足は2027年5月20日、参加票は2027年5月10日までに提出してください').candidates.length,2);
});

test('meeting time and event start/end on the same line are separate confirmed candidates',()=>{
  const result=extract('遠足 2027年5月20日 集合 08:30 開始 09:00 終了 15:00');
  const event=result.candidates.find(c=>c.original.category==='event')!,meeting=result.candidates.find(c=>c.original.category==='meeting')!;
  assert.equal(event.original.startTime,'09:00');assert.equal(event.original.endTime,'15:00');assert.equal(meeting.original.startTime,'08:30');assert.equal(meeting.original.endTime,null);assert.equal(meeting.original.date,event.original.date);
});

test('dedicated adjacent time and place lines attach with exact evidence, not across intervening prose',()=>{
  const text='授業参観 令和9年1月22日(金)\n午後2時から午後3時まで\n場所：体育館';const result=extract(text);assert.equal(result.candidates.length,1);const c=result.candidates[0];assert.equal(c.original.startTime,'14:00');assert.equal(c.original.endTime,'15:00');assert.equal(c.original.location,'体育館');assert.ok(c.evidence.some(e=>e.field==='time'));assert.ok(c.evidence.some(e=>e.field==='location'));for(const e of c.evidence)assert.equal(text.slice(e.start,e.end),e.excerpt);
  const disconnected=extract('授業参観 2027年1月22日\nここから別の説明になります\n午後2時から午後3時まで');assert.equal(disconnected.candidates[0].original.startTime,null);
  const separate=extract('授業参観 2027年1月22日\n午後2時から午後3時まで\n保護者会 2027年1月29日\n午前9時から午前10時まで');assert.deepEqual(separate.candidates.map(c=>c.original.startTime),['14:00','09:00']);
});

test('cancellation, date change and conditional notices do not silently change an external event',()=>{
  const result=extract('運動会の日程変更のお知らせ\n運動会 2027年5月22日\n雨天の場合は延期します\n開催中止が決定しました');
  const event=result.candidates.find(c=>c.original.date)!;assert.equal(event.original.changed,true);assert.equal(event.original.cancelled,false);assert.ok(result.candidates.some(c=>c.issues.some(i=>i.code==='CONDITIONAL')));
  const cancelled=result.candidates.find(c=>c.original.cancelled)!;assert.ok(cancelled);assert.throws(()=>calendarPayload({...cancelled.original,date:'2027-05-22'}),/中止/);
});

test('multi-page cancellation and changes do not contaminate unrelated January event or administrative deadlines',()=>{
  const result=extractSchoolText([{pageNumber:1,text:'令和9年1月22日(金) 授業参観\n参加票は令和9年1月18日までに提出\n教材費500円は令和9年1月20日までに支払い'},{pageNumber:2,text:'日程変更のお知らせ\n授業参観を変更します\n令和9年1月23日(土) 午後2時'},{pageNumber:3,text:'中止のお知らせ\n令和9年2月5日の遠足は中止です\n次回の日程は未定です'}]);
  const january=result.candidates.find(c=>c.original.date==='2027-01-22')!,changed=result.candidates.find(c=>c.original.date==='2027-01-23')!,cancelled=result.candidates.find(c=>c.original.date==='2027-02-05')!;
  assert.equal(january.original.cancelled,false);assert.equal(january.original.changed,false);assert.equal(changed.original.changed,true);assert.equal(changed.original.cancelled,false);assert.equal(cancelled.original.cancelled,true);
  for(const c of result.candidates.filter(c=>['submission','payment'].includes(c.original.category))){assert.equal(c.original.cancelled,false);assert.equal(c.original.changed,false);}
  assert.equal(result.candidates.find(c=>c.original.title.includes('次回'))!.original.cancelled,false);
});

test('same-page named status applies only to that event, resets for different event or date, and never to unrelated deadlines',()=>{
  const result=extract('遠足中止のお知らせ\n日時：2027年2月5日\n参加票の提出期限：2027年2月1日\n授業参観のお知らせ\n日時：2027年2月12日\n運動会の日程変更のお知らせ\n運動会 2027年5月22日\n教材費の支払期限は2027年5月10日\n運動会 2027年10月20日');
  assert.equal(result.candidates.find(c=>c.original.date==='2027-02-05')!.original.cancelled,true);
  for(const date of ['2027-02-01','2027-02-12','2027-05-10','2027-10-20']){const c=result.candidates.find(c=>c.original.date===date)!;assert.equal(c.original.cancelled,false,date);assert.equal(c.original.changed,false,date);}
  assert.equal(result.candidates.find(c=>c.original.date==='2027-05-22')!.original.changed,true);
  const admin=extract('運動会の提出期限を変更します\n運動会 2027年5月22日');assert.equal(admin.candidates[0].original.changed,true);assert.equal(admin.candidates[1].original.changed,false);
});

test('unscoped cancellation header asks for review rather than inventing its subject; conditional cancellation stays conditional',()=>{
  const ambiguous=extract('中止のお知らせ\n授業参観 2027年1月22日');const event=ambiguous.candidates.find(c=>c.original.date)!;assert.equal(event.original.cancelled,false);assert.ok(event.issues.some(i=>i.code==='STATUS_SCOPE_UNCLEAR'));
  const conditional=extract('遠足 2027年2月5日 雨天の場合は中止します').candidates[0];assert.equal(conditional.original.cancelled,false);assert.ok(conditional.issues.some(i=>i.code==='CONDITIONAL'));
  assert.equal(extract('遠足 2027年2月5日は中止です').candidates[0].original.cancelled,true);
});

test('dark/noisy/empty recognition fails honestly, without canned successful candidates',()=>{
  for(const page of [{pageNumber:1,text:''},{pageNumber:1,text:'■□�■□� 遠足 ■□�■□�'},{pageNumber:1,text:'運動会 2027年5月20日',quality:'poor' as const}]){const out=extractSchoolText([page]);assert.equal(out.readability,'unreadable');assert.equal(out.candidates.length,0);assert.equal(out.issues[0].code,'UNREADABLE');}
  const low=extractSchoolText([{pageNumber:1,text:'遠足 2027年5月20日',quality:'uncertain'}]);assert.equal(low.readability,'uncertain');assert.ok(low.candidates[0].issues.some(i=>i.code==='LOW_READABILITY'));
  const unrelated=extract('今日も安全に登下校しましょう。ありがとうございます。');assert.equal(unrelated.candidates.length,0);assert.equal(unrelated.issues[0].code,'NO_ACTIONS');
});

test('selected multi-page offsets, unknown content and resource limits remain bounded',()=>{
  const pages=[{pageNumber:2,text:'🌸 運動会 2027年5月20日\n'}, {pageNumber:5,text:'\n参加票の提出は2027年5月10日です'}];const out=extractSchoolText(pages);assert.equal(out.candidates.length,2);for(const c of out.candidates)for(const e of c.evidence)assert.equal(pages.find(p=>p.pageNumber===e.pageNumber)!.text.slice(e.start,e.end),e.excerpt);
  assert.throws(()=>extractSchoolText(Array.from({length:6},(_,i)=>({pageNumber:i+1,text:'運動会 5月20日'}))),/TEXT_LIMIT/);
  assert.throws(()=>extractSchoolText([{pageNumber:1,text:'a'.repeat(60_001)}]),/TEXT_LIMIT/);
  assert.throws(()=>extractSchoolText([{pageNumber:1,text:'運動会 5月20日'},{pageNumber:1,text:'運動会 5月20日'}]),/TEXT_LIMIT/);
  const tooMany=extract(Array.from({length:81},(_,i)=>`学校行事${i} 2027年5月20日`).join('\n'));assert.equal(tooMany.candidates.length,0);assert.equal(tooMany.issues[0].code,'TOO_MANY_CANDIDATES');
});

test('calendar payload uses confirmed values and opt-in notes/location only',()=>{
  const value={...emptyParentValue(),title:'保護者会',date:'2027-05-20',amountYen:900,notes:'秘密の確認事項',location:'教室'};
  const minimal=calendarPayload(value);assert.equal(minimal.startMs,Date.parse('2027-05-20T00:00:00Z'));assert.equal(minimal.endMs-minimal.startMs,86400000);assert.equal(minimal.allDay,true);assert.ok(!('notes'in minimal));assert.ok(!('location'in minimal));assert.ok(!('amountYen'in minimal));
  const approved=calendarPayload({...value,startTime:'13:00',endTime:'14:00'},true,true);assert.equal(approved.startMs,Date.parse('2027-05-20T04:00:00Z'));assert.equal(approved.notes,value.notes);assert.equal(approved.location,value.location);
  assert.throws(()=>calendarPayload({...value,startTime:'13:00'}),/終了時刻/);
});

test('private receipt digest is SHA-256 for Unicode and standard test vectors',()=>{for(const value of ['', 'abc', 'a'.repeat(1000),'修学旅行 🌸\n保護者会','\ud800'])assert.equal(digestText(value),createHash('sha256').update(value).digest('hex'));});

test('calendar preflight exactly matches native location/notes bounds and normalization before any side effect',()=>{
  const base={...emptyParentValue(),title:'  家族の行事  ',date:'2027-01-22',location:'場'.repeat(200),notes:'補'.repeat(1000)};
  const approved=calendarPayload(base,true,true);assert.equal(approved.title,'家族の行事');assert.equal(approved.location?.length,200);assert.equal(approved.notes?.length,1000);assert.equal(approved.locationApproved,true);
  assert.throws(()=>calendarPayload({...base,location:'場'.repeat(201)},true,true),/200文字/);
  assert.throws(()=>calendarPayload({...base,notes:'補'.repeat(1001)},true,true),/1,000文字/);
  const privateOnly=calendarPayload({...base,location:'場'.repeat(300),notes:'補'.repeat(4000)});assert.ok(!('location'in privateOnly));assert.ok(!('notes'in privateOnly));
  const blank=calendarPayload({...base,location:' ',notes:'\n'},true,true);assert.equal(blank.locationApproved,false);assert.equal(blank.notesApproved,false);assert.ok(!('notes'in blank));
  assert.throws(()=>calendarPayload({...base,title:'題名\n次の行'}),/予定名/);assert.throws(()=>calendarPayload({...base,location:'体育館\n入口'},true),/200文字/);assert.throws(()=>calendarPayload({...base,notes:'注意\u0000'},false,true),/1,000文字/);
});

test('calendar preflight rejects native date and duration boundaries before planning',()=>{
  const base={...emptyParentValue(),title:'行事',date:'2000-01-01'};assert.equal(calendarPayload(base).startMs,Date.parse('2000-01-01T00:00:00Z'));
  assert.throws(()=>calendarPayload({...base,date:'1999-12-31'}),/2000年/);assert.throws(()=>calendarPayload({...base,date:'2101-01-01'}),/2101年/);
  assert.equal(calendarPayload({...base,date:'2027-01-01',endDate:'2028-01-01'}).endMs-Date.parse('2027-01-01T00:00:00Z'),366*86400000);
  assert.throws(()=>calendarPayload({...base,date:'2027-01-01',endDate:'2028-01-02'}),/366日/);
});
