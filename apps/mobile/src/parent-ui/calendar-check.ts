import type {SchoolFlowCalendarBridge, CalendarEvent} from '../../modules/schoolflow-calendar/types';
import type {ParentItem, ParentState} from '../parent/types';

export type CalendarCheck =
  | {status:'registered';eventId:string;signature:string;message:string}
  | {status:'missing';message:string}
  | {status:'unknown';message:string;candidates?:CalendarEvent[]};
const unknown=(message:string,candidates?:CalendarEvent[]):CalendarCheck=>({status:'unknown',message,...(candidates?{candidates}:{})});

/** No mutation and no rebaseline. Caller must explicitly confirm a missing result before clearing a mapping. */
export async function checkCalendarRegistration(
  native:Pick<SchoolFlowCalendarBridge,'listCalendars'|'verifyEvent'|'findDuplicates'>,
  state:ParentState,entry:ParentItem,
):Promise<CalendarCheck>{
  const saved=entry.calendar;
  if(!saved.target)return unknown('登録先の記録がありません。カレンダーで確認してください。');
  const targets=await native.listCalendars();
  if(!targets.some(target=>target.id===saved.target!.id&&target.signature===saved.target!.signature))return unknown('登録先が変更されています。自動で別のカレンダーを選びません。設定を確認してください。');
  const operation=state.batches.flatMap(batch=>batch.operations).find(op=>op.id===saved.lastOperationId&&op.itemId===entry.id&&op.marker===saved.marker);
  if(operation&&(operation.target.id!==saved.target.id||operation.target.signature!==saved.target.signature))return unknown('操作記録の登録先が一致しません。自動で照合結果を保存しません。');
  const destination={calendarId:saved.target.id,marker:saved.marker};
  if(saved.eventId){
    const checked=await native.verifyEvent({...destination,eventId:saved.eventId});
    if(checked.status==='missing')return {status:'missing',message:'この端末では予定が見つかりません。同期の遅れもあるため、家族のカレンダーで確認してください。'};
    if(checked.status!=='verified'||!checked.event)return unknown('登録した予定との一致を確認できません。外部で変更された可能性があります。');
    const event=checked.event;
    if(event.eventId!==saved.eventId||event.calendarId!==saved.target.id||event.marker!==saved.marker||!event.appOwned||!saved.signature||event.signature!==saved.signature)
      return unknown('外部で予定が変わっています。元の確認記録は置き換えず、自動更新・削除を止めています。');
    if(operation?.action==='update'&&operation.payload){
      const payloadCheck=await native.verifyEvent({...destination,eventId:saved.eventId,expectedPayload:operation.payload});
      if(payloadCheck.status!=='verified')return unknown('変更後の内容がカレンダーに反映されたか確認できません。予定を確認してください。');
    }
    return {status:'registered',eventId:event.eventId,signature:event.signature,message:'この端末の予定が、保存していた確認記録と一致しました。'};
  }
  // Current edited item values are not evidence of what an interrupted operation sent.
  if(operation?.action!=='create'||!operation.payload)return unknown('登録時の内容を確認できません。新しく登録する前にカレンダーで確認してください。');
  const found=await native.findDuplicates({calendarId:saved.target.id,calendarSignature:saved.target.signature,...operation.payload,marker:saved.marker});
  const owned=found.filter(event=>event.marker===saved.marker&&event.appOwned&&event.calendarId===saved.target!.id);
  if(owned.length===1){
    const checked=await native.verifyEvent({...destination,eventId:owned[0].eventId,expectedPayload:operation.payload});
    if(checked.status==='verified'&&checked.event?.eventId===owned[0].eventId&&checked.event.marker===saved.marker&&checked.event.appOwned&&checked.event.calendarId===saved.target.id&&checked.event.signature)
      return {status:'registered',eventId:checked.event.eventId,signature:checked.event.signature,message:'この端末で、確認して送った内容と登録済みの予定が一致しました。'};
    return unknown('登録時の内容から変わっている可能性があります。自動で登録済みにしません。',found);
  }
  if(found.length===0)return {status:'missing',message:'近い日時に一致する予定を見つけられませんでした。別の日に移動した可能性もあるため、家族のカレンダーで確認してください。'};
  return unknown('似た予定があるため自動では判断できません。題名・日時・登録先を比べてください。',found);
}
