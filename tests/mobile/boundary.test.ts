import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {inspectMobileCode,inspectMobileConfiguration,inspectMobileUpload} from '../../scripts/check-mobile-boundary';

async function fixture(t:TestContext){
  const root=await mkdtemp(path.join(tmpdir(),'schoolflow-boundary-'));
  t.after(async()=>{const resolved=path.resolve(root);assert.ok(resolved.startsWith(path.resolve(tmpdir())+path.sep)&&path.basename(resolved).startsWith('schoolflow-boundary-'));await rm(resolved,{recursive:true,force:true});});
  const write=async(relative:string,value:string)=>{const target=path.join(root,relative);await mkdir(path.dirname(target),{recursive:true});await writeFile(target,value);};
  await write('apps/mobile/index.ts',"import App from './App'; export default App;");
  await write('apps/mobile/App.tsx',"import React from 'react'; import './src/local'; export default function App(){return null;}");
  await write('apps/mobile/src/local.ts',"import {validDate} from '../../../packages/domain/actions'; export const date=validDate('2027-04-13');");
  await write('packages/domain/actions.ts','export function validDate(value:string){return Boolean(value);}');
  return{root,write};
}

test('boundary follows our pure shared imports while leaving framework networking internals outside the graph',async t=>{
  const{root,write}=await fixture(t);
  await write('node_modules/react/index.js',"fetch('https://framework.example.invalid');");
  await write('apps/mobile/src/assets.ts',"import {Asset} from 'expo-asset'; const asset=Asset.fromModule(1); export const load=()=>asset.downloadAsync(); // fetch and WebSocket are not executed here");
  const result=inspectMobileCode(root);
  assert.deepEqual(result.issues,[]);
  assert.ok(result.files.includes('packages/domain/actions.ts'));
  assert.ok(!result.files.some(file=>file.includes('node_modules')));
  assert.deepEqual(result.externalModules,['expo-asset','react']);
});

test('boundary rejects network aliases, real-input APIs, live mode, runtime environment and dynamic loading',async t=>{
  const{root,write}=await fixture(t);
  const cases=[
    ["const request=globalThis.fetch; request('/v1/items');",'NETWORK_OR_DYNAMIC_CODE'],
    ["const request=globalThis['fetch']; request('/v1/items');",'NETWORK_OR_DYNAMIC_CODE'],
    ["new WebSocket('wss://example.invalid');",'NETWORK_OR_DYNAMIC_CODE'],
    ["const origin='http://127.0.0.1:3000';",'NETWORK_ADDRESS'],
    ["import * as Picker from 'expo-document-picker';",'UNREVIEWED_MODULE'],
    ["function load(fs:any){return fs.getDocumentAsync();}",'INPUT_OR_NETWORK_API'],
    ["function load(fs:any){return fs.downloadAsync('remote');}",'NETWORK_DOWNLOAD'],
    ["const mode='live';",'LIVE_SWITCH'],
    ["const key=process.env.SF_WORKER_TOKEN;",'RUNTIME_ENV'],
    ["const name='fs'; require(name);",'DYNAMIC_REQUIRE'],
    ["import('./hidden');",'DYNAMIC_IMPORT'],
    ["function listen(link:any){link.addEventListener('url',()=>{});}",'SHARE_RECEIVER'],
  ];
  for(const [source,code] of cases){
    await write('apps/mobile/src/unsafe.ts',source);
    assert.ok(inspectMobileCode(root).issues.some(issue=>issue.code===code),`Expected ${code}`);
  }
});

test('shared module imports cannot cross into Node, server configuration or API implementations',async t=>{
  const{root,write}=await fixture(t);
  await write('packages/domain/actions.ts',"import fs from 'node:fs'; import './config'; import '../../services/api/src/client'; export function validDate(){return true;}");
  await write('packages/domain/config.ts',"export const value='server-only';");
  await write('services/api/src/client.ts','export const client={};');
  const result=inspectMobileCode(root);
  assert.ok(result.issues.some(issue=>issue.code==='SERVER_IMPORT'&&issue.detail==='node:fs'));
  assert.equal(result.issues.filter(issue=>issue.code==='SERVER_BOUNDARY').length,2);
});

function configuration(){
  const blocked=['INTERNET','ACCESS_NETWORK_STATE','CAMERA','RECORD_AUDIO','READ_EXTERNAL_STORAGE','WRITE_EXTERNAL_STORAGE','READ_MEDIA_IMAGES','READ_MEDIA_VIDEO'].map(name=>'android.permission.'+name);
  return{
    config:{updates:{enabled:false,checkAutomatically:'NEVER',fallbackToCacheTimeout:0},extra:{schoolflowMode:'demo',cloudConnected:false},android:{allowBackup:false,permissions:[],blockedPermissions:blocked},ios:{infoPlist:{}},plugins:['expo-sqlite']},
    eas:{build:{preview:{developmentClient:false,distribution:'internal',android:{buildType:'apk'},ios:{simulator:false},env:{SCHOOLFLOW_MODE:'demo',EXPO_NO_DOTENV:'1'}}}},
  };
}
test('preview configuration must disable updates, networking and input permissions and use standalone profiles',()=>{
  const{config,eas}=configuration();assert.deepEqual(inspectMobileConfiguration(config,eas),[]);
  const invalid:any=structuredClone(config);invalid.updates.enabled=true;invalid.android.blockedPermissions=[];invalid.scheme='schoolflow';invalid.ios.infoPlist.NSCameraUsageDescription='camera';invalid.extra.schoolflowMode='live';
  const invalidEas:any=structuredClone(eas);invalidEas.build.preview.developmentClient=true;invalidEas.build.preview.android.buildType='app-bundle';
  const codes=new Set(inspectMobileConfiguration(invalid,invalidEas).map(issue=>issue.code));
  for(const code of ['REMOTE_UPDATES','ANDROID_PERMISSION_NOT_BLOCKED','INCOMING_LINKS','IOS_INPUT_PERMISSION','DEMO_MODE','PREVIEW_PROFILE','BUILD_MODE'])assert.ok(codes.has(code));
});

const uploadRules=['/*','!/.easignore','!/package.json','!/apps','/apps/*','!/apps/mobile','/apps/mobile/*','!/apps/mobile/App.tsx','!/apps/mobile/index.ts','!/apps/mobile/src','!/packages','/packages/*','!/packages/domain','/packages/domain/*','!/packages/domain/actions.ts'].join('\n');
test('upload rules exclude credentials, runtime data and build output without removing needed source',async t=>{
  const{root,write}=await fixture(t);
  await write('.easignore',uploadRules);await write('package.json','{}');await write('.env','SF_WORKER_TOKEN=not-for-the-archive');
  await write('.local/postgres/base/database','local-data');await write('credentials.json','local-key');
  const required=['package.json','apps/mobile/App.tsx','apps/mobile/index.ts','apps/mobile/src/local.ts','packages/domain/actions.ts'];
  const result=inspectMobileUpload(root,required);
  assert.deepEqual(result.issues,[]);
  assert.ok(!result.files.includes('.env'));assert.ok(result.files.includes('apps/mobile/src/local.ts'));
  const missing=inspectMobileUpload(root,[...required,'apps/mobile/assets/missing.png']);
  assert.ok(missing.issues.some(issue=>issue.code==='UPLOAD_REQUIRED_MISSING'));
});

test('upload review detects missing exclusions and secret content without returning the secret value',async t=>{
  const{root,write}=await fixture(t);
  assert.equal(inspectMobileUpload(root,[]).issues[0].code,'EASIGNORE_MISSING');
  await write('.easignore','node_modules/\n');
  assert.ok(inspectMobileUpload(root,[]).issues.some(issue=>issue.code==='UPLOAD_EXCLUSION_MISSING'));
  await write('.easignore',uploadRules);
  const secret='synthetic-test-secret-do-not-ship';
  await write('apps/mobile/src/mistake.ts',`export const value='${secret}';`);
  const result=inspectMobileUpload(root,[],[secret]);
  assert.ok(result.issues.some(issue=>issue.code==='UPLOAD_SECRET_CONTENT'));
  assert.ok(!JSON.stringify(result).includes(secret));
});
