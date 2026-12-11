import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {inspectMobileCode,inspectMobileConfiguration} from '../../scripts/check-mobile-boundary';
import {mobileBundleRequirements} from '../../scripts/check-mobile-bundles';

function parentConfig(){
  return{
    updates:{enabled:false,checkAutomatically:'NEVER',fallbackToCacheTimeout:0},
    extra:{schoolflowMode:'parent-local',cloudConnected:false},
    android:{allowBackup:false,permissions:['CAMERA','READ_CALENDAR','WRITE_CALENDAR'].map(x=>'android.permission.'+x),blockedPermissions:['INTERNET','ACCESS_NETWORK_STATE','RECORD_AUDIO','READ_EXTERNAL_STORAGE','WRITE_EXTERNAL_STORAGE','READ_MEDIA_IMAGES','READ_MEDIA_VIDEO','MANAGE_EXTERNAL_STORAGE','READ_MEDIA_AUDIO','SYSTEM_ALERT_WINDOW'].map(x=>'android.permission.'+x).concat('com.google.android.gms.permission.AD_ID')},
    ios:{infoPlist:{NSCameraUsageDescription:'端末で読み取り',NSCalendarsUsageDescription:'確認した予定の登録',NSCalendarsFullAccessUsageDescription:'重複と変更の確認'}},
    plugins:['expo-sqlite','./plugins/with-preview-signing.cjs','./plugins/with-parent-privacy.cjs'],
  };
}
const eas={build:{preview:{developmentClient:false,distribution:'internal',android:{buildType:'apk'},ios:{simulator:false},env:{SCHOOLFLOW_MODE:'parent-local',EXPO_NO_DOTENV:'1'}}}};
test('parent-local permits only explicit camera/calendar access while preserving no-network and backup boundaries',()=>{
  assert.deepEqual(inspectMobileConfiguration(parentConfig(),eas),[]);
  const bad=parentConfig();bad.android.permissions.push('android.permission.INTERNET');bad.android.blockedPermissions=bad.android.blockedPermissions.filter(x=>!x.endsWith('.INTERNET'));
  const codes=inspectMobileConfiguration(bad,eas).map(x=>x.code);
  assert.ok(codes.includes('ANDROID_PERMISSIONS'));assert.ok(codes.includes('ANDROID_PERMISSION_NOT_BLOCKED'));
});
test('parent-local requires privacy plugin, calendar explanations and matching build mode',()=>{
  const bad=parentConfig();bad.plugins=bad.plugins.filter(x=>!x.includes('parent-privacy'));bad.ios.infoPlist.NSCalendarsFullAccessUsageDescription='';
  const mixed=structuredClone(eas);mixed.build.preview.env.SCHOOLFLOW_MODE='demo';
  const codes=inspectMobileConfiguration(bad,mixed).map(x=>x.code);
  for(const code of ['PARENT_PRIVACY_PLUGIN','IOS_PERMISSION_DESCRIPTION','BUILD_MODE'])assert.ok(codes.includes(code));
});
test('only reviewed literal native bridges are allowed and native networking/logging is rejected',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'schoolflow-parent-boundary-'));
  t.after(async()=>{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));assert.ok(path.basename(root).startsWith('schoolflow-parent-boundary-'));await fs.rm(root,{recursive:true,force:true});});
  const write=async(file:string,text:string)=>{const target=path.join(root,file);await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,text);};
  await write('apps/mobile/index.ts',"import App from './App';export default App;");
  await write('apps/mobile/App.tsx',"import calendar from './modules/schoolflow-calendar';export default calendar;");
  await write('apps/mobile/modules/schoolflow-calendar/index.ts',"import {requireNativeModule as load} from 'expo-modules-core';export default load('SchoolFlowCalendar');");
  assert.deepEqual(inspectMobileCode(root).issues,[]);
  await write('apps/mobile/modules/schoolflow-calendar/index.ts',"import {requireNativeModule as load} from 'expo-modules-core';const bypass=load;export default bypass('OtherModule');");
  assert.ok(inspectMobileCode(root).issues.some(x=>x.code==='UNREVIEWED_NATIVE_BRIDGE'));
  await write('apps/mobile/modules/schoolflow-calendar/index.ts',"import {requireNativeModule as load} from 'expo-modules-core';export default load('ArbitraryNetworkModule');");
  assert.ok(inspectMobileCode(root).issues.some(x=>x.code==='UNREVIEWED_NATIVE_BRIDGE'));
  await write('apps/mobile/src/bypass.ts',"import {requireNativeModule} from 'expo-modules-core';requireNativeModule('SchoolFlowCalendar');");
  assert.ok(inspectMobileCode(root).issues.some(x=>x.file.endsWith('bypass.ts')&&x.code==='UNREVIEWED_NATIVE_BRIDGE'));
  await write('apps/mobile/modules/schoolflow-calendar/ios/Bad.swift','let task = URLSession.shared; print("private event")');
  const codes=inspectMobileCode(root).issues.map(x=>x.code);assert.ok(codes.includes('NATIVE_NETWORK_API'));assert.ok(codes.includes('NATIVE_RUNTIME_LOG'));
});
test('bundle contract distinguishes legacy Metro samples from native parent APK assets',()=>{
  const demo=mobileBundleRequirements('demo'),parent=mobileBundleRequirements('parent-local');
  assert.equal(demo.metroSyntheticSamples,true);assert.ok(demo.applicationSources.includes('src/demo/index.ts'));
  assert.equal(parent.metroSyntheticSamples,false);assert.equal(parent.nativeAssetsRequirePackageInspection,true);
  assert.ok(parent.applicationSources.includes('src/parent/index.ts'));
  assert.ok(parent.applicationSources.includes('modules/schoolflow-calendar/index.ts'));
  assert.throws(()=>mobileBundleRequirements('live'));
});
