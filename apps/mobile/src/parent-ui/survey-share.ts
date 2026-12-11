import {ParentError,type ParentRepository} from '../parent';

/** Recheck after the confirmation dialog; stale UI cannot authorize an outbound handoff. */
export async function shareSurveyWhenAllowed(repository:Pick<ParentRepository,'load'>,confirm:()=>Promise<boolean>,share:()=>Promise<unknown>):Promise<boolean>{
  async function allowed(){
    const result=await repository.load();
    if(result.status!=='ready'||result.state.settings.offlineOnly)
      throw new ParentError('OUTBOUND_DISABLED','外部への受け渡しを停止しています。評価はこの端末に保存できます。提出する場合は、設定と内容を確認してから停止を解除してください。');
  }
  await allowed();if(!await confirm())return false;await allowed();await share();return true;
}
