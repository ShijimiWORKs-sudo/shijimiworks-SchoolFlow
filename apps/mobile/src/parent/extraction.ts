import {validDate} from '../../../../packages/domain/actions';
import type {ExtractionOptions,ParentCandidate,ParentCategory,ParentEvidence,ParentExtraction,ParentIssue,ParentPage,ParentValue} from './types';

export function emptyParentValue(category:ParentCategory='event'):ParentValue{return{category,title:'',date:null,endDate:null,startTime:null,endTime:null,amountYen:null,location:'',notes:'',conditions:[],cancelled:false,changed:false,dateExpression:''};}
export function canonical(value:unknown):string{if(Array.isArray(value))return'['+value.map(canonical).join(',')+']';if(value&&typeof value==='object')return'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical((value as Record<string,unknown>)[key])).join(',')+'}';return JSON.stringify(value);}
/** A non-secret, deterministic duplicate hint. Never an authorization or exactly-once key. */
export function candidateFingerprint(value:ParentValue):string{
  const text=canonical({category:value.category,title:value.title.normalize('NFKC').replace(/\s/g,''),date:value.date,endDate:value.endDate,startTime:value.startTime,endTime:value.endTime,amountYen:value.amountYen,location:value.location.normalize('NFKC').replace(/\s/g,'')});
  let a=2166136261,b=0x9e3779b9;for(let i=0;i<text.length;i++){a=Math.imul(a^text.charCodeAt(i),16777619);b=Math.imul(b^text.charCodeAt(i),2246822519);}return`sf1-${(a>>>0).toString(16).padStart(8,'0')}${(b>>>0).toString(16).padStart(8,'0')}-${text.length}`;
}
const issue=(code:string,message:string,severity:'warning'|'error'='warning'):ParentIssue=>({code,message,severity});
const eventWords=/授業参観|参観日|運動会|遠足|修学旅行|保護者会|懇談会|面談|入学式|卒業式|説明会|発表会|避難訓練|始業式|終業式|学校行事|PTA|行事名/;
interface Segment{pageNumber:number;start:number;end:number;text:string;normalized:string}
function segments(pages:ParentPage[]):Segment[]{return pages.flatMap(page=>[...page.text.matchAll(/[^\r\n。；;]+[。；;]?/g)].flatMap(match=>{
  const text=match[0],start=match.index!;const parts=[...text.matchAll(/[^、]+/g)].flatMap(part=>{
    // Separate an event and an explicit administrative deadline even without punctuation.
    const cuts=[...part[0].matchAll(/(?:提出期限|提出締切|申込期限|回答期限|支払期限|納入期限)\s*[:：は]?/g)].map(hit=>hit.index!).filter(index=>index>0&&dates(part[0].slice(0,index).normalize('NFKC'),null).length>0);
    return [0,...cuts].map((from,index)=>({0:part[0].slice(from,[...cuts,part[0].length][index]),index:part.index!+from}));
  });
  // A material list remains one unit; dated clauses are separate actions.
  const chosen=/持ち物|持参品/.test(text)?[{0:text,index:0}]:parts;
  return chosen.map(part=>({pageNumber:page.pageNumber,start:start+part.index!,end:start+part.index!+part[0].length,text:part[0],normalized:part[0].normalize('NFKC').trim()}));
}));}
function evidence(line:Segment,field:string):ParentEvidence{return{pageNumber:line.pageNumber,start:line.start,end:line.end,excerpt:line.text,field};}
function number(text:string):number{if(/^\d+$/.test(text))return Number(text);if(text==='元')return 1;const digits='〇一二三四五六七八九';if(text==='十')return 10;if(text.includes('十')){const[ten,one]=text.split('十');return(ten?digits.indexOf(ten):1)*10+(one?digits.indexOf(one):0);}return digits.indexOf(text);}
interface DateMatch {value:string|null;expression:string;issues:ParentIssue[];explicitYear:number|null}
const datePattern=/(?:(令和|平成)(元|\d{1,2}|[一二三四五六七八九十]{1,3})年|(\d{4})[年/.-])?(\d{1,2}|[一二三四五六七八九十]{1,3})[月/.-](\d{1,2}|[一二三四五六七八九十]{1,3})日?(?:\s*[（(]([日月火水木金土])(?:曜日|曜)?[）)])?/g;
function dates(text:string,contextYear:number|null):DateMatch[]{return [...text.matchAll(datePattern)].map(match=>{
  const explicitYear=match[1]?number(match[2])+(match[1]==='令和'?2018:1988):match[3]?Number(match[3]):null;
  const year=explicitYear??contextYear,month=number(match[4]),day=number(match[5]),issues:ParentIssue[]=[];
  let value=year?`${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`:null;
  if(!year){issues.push(issue('YEAR_UNKNOWN','年が書かれていません。年を確認するまで日付は未定です。'));if(!validDate(`2000-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`))issues.push(issue('INVALID_DATE','実在する月日を確認してください。','error'));}
  else if(!explicitYear)issues.push(issue('YEAR_CONTEXT','同じプリントに記載された年、または指定された年を補っています。年を確認してください。'));
  if(value&&(!validDate(value)||match[1]==='令和'&&value<'2019-05-01'||match[1]==='平成'&&(value<'1989-01-08'||value>'2019-04-30'))){value=null;issues.push(issue('INVALID_DATE','実在する日付・和暦の期間を確認してください。','error'));}
  if(value&&match[6]&&'日月火水木金土'[new Date(value+'T00:00:00Z').getUTCDay()]!==match[6])issues.push(issue('WEEKDAY_MISMATCH','日付と曜日が一致しません。日付を訂正するか未定にしてください。','error'));
  return{value,expression:match[0],issues,explicitYear};
});}
function times(text:string):{time:string;index:number;label:string;ambiguous:boolean}[]{
  return [...text.matchAll(/(午前|午後)?\s*(\d{1,2})(?:時(?:(\d{1,2})分?|半)?|:(\d{2}))/g)].map(match=>{
    let hour=Number(match[2]);const minute=match[0].endsWith('半')?30:Number(match[3]??match[4]??0);const prefix=text.slice(Math.max(0,match.index!-8),match.index!),label=[...prefix.matchAll(/集合|終了|解散|開始|開会/g)].at(-1)?.[0];
    if(match[1]==='午後'&&hour<12)hour+=12;if(match[1]==='午前'&&hour===12)hour=0;
    const invalid=hour>23||minute>59||Boolean(match[1]&&Number(match[2])>12);
    return{time:invalid?'':`${String(hour).padStart(2,'0')}:${String(minute).padStart(2,'0')}`,index:match.index!,label:label==='集合'?'meeting':label==='終了'||label==='解散'?'end':label==='開始'||label==='開会'?'start':'',ambiguous:!match[1]&&hour>=1&&hour<=12&&!match[4]};
  });
}
function category(text:string):ParentCategory|null{
  if(/支払|納入|納付|集金|振込|[\d,]+\s*円/.test(text))return'payment';
  if(/提出|参加票|申込書|申込期限|回答|返却/.test(text))return'submission';
  if(/持ち物|持参|用意する|準備する/.test(text))return'material';
  if(/集合/.test(text))return'meeting';
  if(/締切|締め切り|期限/.test(text))return'deadline';
  if(eventWords.test(text)||/開催|日時|日程|開始|終了/.test(text))return'event';
  if(/注意|お願い|雨天|場合|変更|中止|延期|連絡/.test(text))return'notice';return null;
}
function titleFor(text:string,kind:ParentCategory,context:string):string{
  const stripped=text.replace(datePattern,'').replace(/(午前|午後)?\s*\d{1,2}(?:時(?:\d{1,2}分?|半)?|:\d{2})/g,'').replace(/^[\s:：・\d.]+|[\s:：。]+$/g,'').trim();
  if(kind==='event'&&context&&/^(日時|日程|開催日|開始|終了|時間)/.test(text))return context;
  return stripped.slice(0,120)||context||({event:'学校行事',submission:'提出物',deadline:'期限のお知らせ',material:'持ち物',payment:'支払のお知らせ',meeting:'集合時間',notice:'保護者へのお知らせ'}[kind]);
}

/** Deterministic local rules over the supplied OCR text. No clock, network, model or fixture lookup. */
export function extractSchoolText(pages:ParentPage[],options:ExtractionOptions={}):ParentExtraction{
  if(!pages.length||pages.length>5||new Set(pages.map(p=>p.pageNumber)).size!==pages.length||pages.some(p=>!Number.isInteger(p.pageNumber)||p.pageNumber<1||p.pageNumber>50||typeof p.text!=='string'||p.text.length>60_000)||pages.reduce((n,p)=>n+p.text.length,0)>200_000)throw new Error('TEXT_LIMIT');
  if(options.confirmedYear!==undefined&&(!Number.isInteger(options.confirmedYear)||options.confirmedYear<1900||options.confirmedYear>2199))throw new Error('INVALID_YEAR');
  const joined=pages.map(page=>page.text).join('\n'),meaningful=(joined.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{L}\p{N}]/gu)??[]).length;
  if(meaningful<8||pages.every(page=>page.quality==='poor')||(joined.match(/[�□■]/g)??[]).length/Math.max(1,joined.length)>.25)return{readability:'unreadable',candidates:[],issues:[issue('UNREADABLE','文字をうまく読み取れませんでした。明るい場所で撮り直すか、文章を訂正してください。','error')]};
  const lines=segments(pages),explicit=lines.flatMap(line=>[
    ...dates(line.normalized,null).filter(date=>date.explicitYear!==null).map(date=>({year:date.explicitYear!,line})),
    ...[...line.normalized.matchAll(/(?:(令和|平成)(元|\d{1,2}|[一二三四五六七八九十]{1,3})|(\d{4}))年(?!度)/g)].map(match=>({year:match[1]?number(match[2])+(match[1]==='令和'?2018:1988):Number(match[3]),line})),
  ]);
  const years=new Set(explicit.map(entry=>entry.year)),contextYear=options.confirmedYear??(years.size===1?[...years][0]:null);
  const headerYear=explicit.find(entry=>entry.year===contextYear)?.line;
  const candidates:ParentCandidate[]=[],globalIssues:ParentIssue[]=[];
  let contextTitle='',previous:ParentCandidate|null=null,previousSourceIndex=-2,contextPage=0;
  let statusEvent='',statusDate:string|null=null,statusChanged=false,statusCancelled=false,statusEvidence:Segment|null=null,unscopedStatus:Segment|null=null;
  const uncertain=pages.some(page=>page.quality==='poor'||page.quality==='uncertain');
  for(const [lineIndex,line] of lines.entries()){
    const text=line.normalized;if(!text)continue;
    if(contextPage!==line.pageNumber){contextPage=line.pageNumber;contextTitle='';previous=null;previousSourceIndex=-2;statusEvent='';statusDate=null;statusChanged=false;statusCancelled=false;statusEvidence=null;unscopedStatus=null;}
    const heading=eventWords.exec(text),lineDates=dates(text,contextYear),lineCategory=category(text),conditional=/雨天|場合|ときは|なら|際は/.test(text);
    const lineChanged=!conditional&&/変更|延期|訂正/.test(text),lineCancelled=!conditional&&/開催中止|中止(?:です|します|となりました|となります|決定|が決定|のお知らせ)/.test(text);
    const genericStatusHeader=!heading&&/^(?:日程)?(?:変更|訂正|中止)(?:のお知らせ|について|についてのお知らせ)?[。\s]*$/.test(text);
    if(genericStatusHeader){statusEvent='';statusDate=null;statusChanged=false;statusCancelled=false;statusEvidence=null;unscopedStatus=line;contextTitle='';}
    if(heading&&lineCategory==='event'){
      const differentDate=statusDate!==null&&lineDates[0]?.value!==undefined&&lineDates[0].value!==null&&lineDates[0].value!==statusDate;
      const newPlainHeading=!lineDates.length&&!lineChanged&&!lineCancelled;
      if(heading[0]!==statusEvent||differentDate||newPlainHeading){statusChanged=false;statusCancelled=false;statusEvidence=null;statusDate=null;}
      statusEvent=heading[0];
      if(lineChanged||lineCancelled){statusChanged=lineChanged;statusCancelled=lineCancelled;statusEvidence=line;unscopedStatus=null;}
      if(lineDates[0]?.value)statusDate=lineDates[0].value;
      contextTitle=!lineDates.length?text.replace(/のお知らせ.*$/,'').replace(/^行事名[:：\s]*/,'').slice(0,120):heading[0];
    }
    const location=text.match(/(?:場所|会場)\s*[:：は]?\s*(.+)/)?.[1]?.trim();
    if(location&&previous&&previous.original.category==='event'&&lineIndex===previousSourceIndex+1&&!dates(text,contextYear).length){previous.original.location=location.slice(0,300);previous.evidence.push(evidence(line,'location'));previousSourceIndex=lineIndex;continue;}
    const parsedDates=lineDates,parsedTimes=times(text),baseKind=lineCategory??(parsedDates.length&&contextTitle?'event':null),kind=baseKind==='meeting'&&(eventWords.test(text)||parsedTimes.some(time=>time.label==='start'||time.label==='end'))?'event':baseKind;
    const timeRemainder=text.replace(/(午前|午後)?\s*\d{1,2}(?:時(?:\d{1,2}分?|半)?|:\d{2})/g,'').replace(/開始|終了|開会|解散|時間|時刻|から|まで|[\s:：〜～~—－\-。]/g,'');
    if(previous?.original.category==='event'&&lineIndex===previousSourceIndex+1&&!previous.original.startTime&&!parsedDates.length&&parsedTimes.length&&!timeRemainder){
      previous.original.startTime=parsedTimes[0].time||null;previous.original.endTime=parsedTimes[1]?.time||null;previous.evidence.push(evidence(line,'time'));previousSourceIndex=lineIndex;
      if(parsedTimes.some(time=>!time.time))previous.issues.push(issue('INVALID_TIME','時刻を読み取れませんでした。24時間表記で確認してください。','error'));
      if(parsedTimes.some(time=>time.ambiguous))previous.issues.push(issue('AM_PM_UNKNOWN','午前・午後が明確でない時刻があります。24時間表記で確認してください。'));
      if(!previous.original.endTime)previous.issues.push(issue('END_UNKNOWN','終了時刻が不明です。カレンダー登録前に終了時刻を入力してください。'));
      if(previous.original.startTime&&previous.original.endTime&&previous.original.endTime<=previous.original.startTime&&(!previous.original.endDate||previous.original.endDate===previous.original.date))previous.issues.push(issue('TIME_ORDER','終了が開始より前です。日付と時刻を訂正してください。','error'));
      continue;
    }
    if(!kind)continue;
    if(kind==='event'&&heading&&!parsedDates.length&&!parsedTimes.length&&!/中止|変更|延期/.test(text))continue;
    const value=emptyParentValue(kind),issues:ParentIssue[]=[],refs=[evidence(line,'source')];
    value.title=titleFor(text,kind,contextTitle);value.notes=line.text.trim().slice(0,4000);value.location=location?.slice(0,300)??'';
    if(line.text.trim().length>4000)issues.push(issue('LONG_TEXT','長い文章のメモは一部です。全文は原文で確認してください。'));
    const sameEvent=kind==='event'&&!!statusEvent&&!!statusEvidence&&(!!heading||parsedDates.length>0)&&(!statusDate||!parsedDates[0]?.value||statusDate===parsedDates[0].value);
    value.changed=lineChanged||(sameEvent&&statusChanged);value.cancelled=lineCancelled||(sameEvent&&statusCancelled);
    if(sameEvent&&statusEvidence!==line)refs.push(evidence(statusEvidence!,'event_status'));
    if(kind==='event'&&unscopedStatus){issues.push(issue('STATUS_SCOPE_UNCLEAR','変更・中止のお知らせがありますが、この行事が対象かは確認が必要です。自動では中止や変更にしません。'));refs.push(evidence(unscopedStatus,'status_scope'));unscopedStatus=null;}
    if(sameEvent&&parsedDates[0]?.value)statusDate=parsedDates[0].value;
    if(/雨天|場合|対象者|希望者|該当者|延期/.test(text)){value.conditions=[line.text.trim().slice(0,2000)];issues.push(issue('CONDITIONAL','条件により予定が変わります。原文を確認してください。'));}
    if(value.changed)issues.push(issue('CHANGED','変更のお知らせです。外部カレンダーの既存予定は自動で変更しません。'));
    if(value.cancelled)issues.push(issue('CANCELLED','中止のお知らせです。外部の予定を消すときは別途確認が必要です。'));
    if(parsedDates.length){
      value.date=parsedDates[0].value;value.dateExpression=parsedDates.map(date=>date.expression).join(' / ');issues.push(...parsedDates.flatMap(date=>date.issues));
      if(parsedDates.length===2&&/から|〜|～|~|まで/.test(text)&&kind==='event')value.endDate=parsedDates[1].value;
      else if(parsedDates.length>1)issues.push(issue('MULTIPLE_DATES','同じ文に複数の日付があります。用途ごとに確認・訂正してください。','error'));
      if(parsedDates.some(date=>!date.explicitYear)&&headerYear)refs.push(evidence(headerYear,'year'));
    }
    if(value.date&&value.endDate&&value.endDate<value.date)issues.push(issue('DATE_ORDER','終了日が開始日より前です。日付を訂正してください。','error'));
    if(parsedTimes.some(time=>!time.time))issues.push(issue('INVALID_TIME','時刻を読み取れませんでした。24時間表記で確認してください。','error'));
    const ownTimes=parsedTimes.filter(time=>kind==='meeting'?time.label==='meeting'||!time.label:time.label!=='meeting');
    if(ownTimes.length){value.startTime=ownTimes[0].time||null;value.endTime=(ownTimes.find(time=>time.label==='end')??ownTimes[1])?.time||null;}
    if(parsedTimes.some(time=>time.ambiguous))issues.push(issue('AM_PM_UNKNOWN','午前・午後が明確でない時刻があります。24時間表記で確認してください。'));
    if(value.endTime&&value.startTime&&value.endTime<=value.startTime&&(!value.endDate||value.endDate===value.date))issues.push(issue('TIME_ORDER','終了が開始より前です。日付と時刻を訂正してください。','error'));
    if(value.startTime&&!value.endTime)issues.push(issue('END_UNKNOWN','終了時刻が不明です。カレンダー登録前に終了時刻を入力してください。'));
    const amount=text.match(/(?:[¥￥]\s*)?([\d,]+)\s*円/);if(amount){const yen=Number(amount[1].replaceAll(',',''));if(Number.isSafeInteger(yen)&&yen<=1_000_000_000)value.amountYen=yen;else issues.push(issue('AMOUNT_UNKNOWN','金額を読み取れませんでした。原文の金額を確認してください。','error'));}
    if(!value.date)issues.push(issue('DATE_UNKNOWN','日付が未定です。確認するまでカレンダーには登録できません。'));
    if(/当日|翌日|来週|明日/.test(text))issues.push(issue('RELATIVE_DATE','相対的な日付です。どの行事の日か確認してください。'));
    if(uncertain)issues.push(issue('LOW_READABILITY','読みにくいページがあります。原文と読み取った文字を照合してください。'));
    const candidate:ParentCandidate={id:`candidate-${line.pageNumber}-${line.start}-${kind}`,fingerprint:'',revision:1,original:value,edited:null,evidence:refs,issues:[...new Map(issues.map(entry=>[entry.code,entry])).values()],confirmedItemId:null};
    candidates.push(candidate);previous=candidate;previousSourceIndex=lineIndex;
    const meeting=parsedTimes.find(time=>time.label==='meeting');
    if(kind==='event'&&meeting){
      const meetingValue:ParentValue={...value,category:'meeting',title:(contextTitle||value.title).slice(0,117)+' 集合',startTime:meeting.time||null,endTime:null,endDate:null};
      const meetingIssues=candidate.issues.filter(entry=>!['TIME_ORDER','END_UNKNOWN'].includes(entry.code));meetingIssues.push(issue('END_UNKNOWN','集合の終了時刻が不明です。登録する場合は終了時刻を確認してください。'));
      candidates.push({...candidate,id:`candidate-${line.pageNumber}-${line.start}-meeting`,original:meetingValue,evidence:[...refs],issues:meetingIssues});
    }
  }
  const events=candidates.filter(candidate=>candidate.original.category==='event'&&candidate.original.date&&!candidate.original.cancelled);
  const eventDates=new Set(events.map(candidate=>candidate.original.date!));
  for(const candidate of candidates){
    if(!candidate.original.date&&/当日/.test(candidate.original.notes)&&eventDates.size===1){candidate.original.date=[...eventDates][0];candidate.evidence.push(...events[0].evidence.map(ref=>({...ref,field:'relative_date'})));candidate.issues=candidate.issues.filter(entry=>!['DATE_UNKNOWN','YEAR_UNKNOWN'].includes(entry.code));}
    candidate.fingerprint=candidateFingerprint(candidate.original);
  }
  if(candidates.length>80)return{readability:'uncertain',candidates:[],issues:[issue('TOO_MANY_CANDIDATES','読み取った項目が多いため、ページを分けて取り込んでください。','error')]};
  if(!candidates.length)globalIssues.push(issue('NO_ACTIONS','予定や期限を見つけられませんでした。文字を訂正するか手入力してください。'));
  return{readability:uncertain?'uncertain':'readable',candidates,issues:globalIssues};
}
