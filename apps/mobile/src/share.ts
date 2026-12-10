import {Asset} from 'expo-asset';
import {Directory,File,Paths} from 'expo-file-system';
import {copyAsync} from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';

export type ShareResult='handed_off'|'unavailable';
const shareDirectory=()=>new Directory(Paths.cache,'schoolflow-demo-share');

/** Only outbound copies of confirmed ICS and known bundled synthetic assets. */
export async function shareIcs(text:string):Promise<ShareResult>{
  if(!await Sharing.isAvailableAsync())return 'unavailable';
  if(!text.startsWith('BEGIN:VCALENDAR\r\n')||text.length>200_000)throw new Error('INVALID_ICS');
  const directory=shareDirectory();directory.create({idempotent:true,intermediates:true});
  const file=new File(directory,'SchoolFlow-demo.ics');file.create({overwrite:true});file.write(text);
  await Sharing.shareAsync(file.uri,{mimeType:'text/calendar',UTI:'public.calendar-event',dialogTitle:'予定を共有する（保存先で結果をご確認ください）'});
  return 'handed_off';
}

export async function shareBundledAsset(module:number,mimeType:string):Promise<ShareResult>{
  if(!await Sharing.isAvailableAsync())return 'unavailable';
  if(!['application/pdf','image/png','image/jpeg'].includes(mimeType))throw new Error('INVALID_SAMPLE');
  const asset=Asset.fromModule(module);await asset.downloadAsync();
  if(!asset.localUri||/^https?:/i.test(asset.localUri))throw new Error('BUNDLED_SAMPLE_UNAVAILABLE');
  const directory=shareDirectory();directory.create({idempotent:true,intermediates:true});
  const extension=mimeType==='application/pdf'?'pdf':mimeType==='image/png'?'png':'jpg';
  const file=new File(directory,`SchoolFlow-synthetic-sample.${extension}`);
  // Standalone Android images resolve to a drawable name, not a file:// URI.
  // The supported legacy copier opens bundled raw/drawable resources as well as files.
  if(file.exists)file.delete();await copyAsync({from:asset.localUri,to:file.uri});
  await Sharing.shareAsync(file.uri,{mimeType,dialogTitle:'同梱の合成サンプルを開く'});
  return 'handed_off';
}

/** Removes only this demo's temporary outbound copies, never user-owned files. */
export function clearDemoShareFiles(){const directory=shareDirectory();if(directory.exists)directory.delete();}
