import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {parse} from 'dotenv';
import pg from 'pg';
import {FilePrivateStorage,bytesInput} from '../../services/api/src/storage.js';
import {PgWorkerRepository} from '../../services/worker/src/repository.js';
import {runMaintenance} from '../../services/worker/src/maintenance.js';

type Json=Record<string,any>;
const origin='http://127.0.0.1:3000';
/** A separate node:test process loads the BFF only after its environment points to a disposable database. */
test('Disposable PostgreSQL: household then account HTTP deletion physically erases fixture Auth and storage',{timeout:120_000,concurrency:false},async t=>{
  const root=process.cwd();const environment={...parse(await fs.readFile(path.join(root,'.env'),'utf8')),...process.env};
  assert.equal(environment.SF_MODE,'local','Account deletion integration is restricted to the synthetic local environment.');
  const database=`sf_account_${Date.now()}_${randomUUID().slice(0,8)}`;assert.match(database,/^sf_account_[0-9]+_[0-9a-f]{8}$/);
  const admin=new pg.Client({connectionString:environment.SF_ADMIN_DATABASE_URL});await admin.connect();
  const directory=await fs.mkdtemp(path.join(tmpdir(),'schoolflow-account-delete-'));
  const originalPool=pg.Pool;const openedPools:pg.Pool[]=[];
  class TrackingPool extends originalPool{constructor(config?:pg.PoolConfig){super(config);openedPools.push(this);}}
  let owner:pg.Client|undefined;let created=false;
  try{
    await admin.query(`CREATE DATABASE ${database}`);created=true;
    for(const [key,value]of Object.entries(environment))if(value!==undefined&&key.startsWith('SF_'))process.env[key]=value;
    for(const key of ['SF_ADMIN_DATABASE_URL','SF_API_DATABASE_URL','SF_AUTH_DATABASE_URL','SF_WORKER_DATABASE_URL']){const uri=new URL(environment[key]!);uri.pathname=`/${database}`;process.env[key]=uri.toString();}
    process.env.SF_STORAGE_PATH=path.join(directory,'objects');process.env.SF_APP_ORIGIN=origin;process.env.SF_WORKER_URL='http://127.0.0.1:1';process.env.SF_PROVIDER_CONFIG_VERSION='local-fixture-v1';
    owner=new pg.Client({connectionString:process.env.SF_ADMIN_DATABASE_URL});await owner.connect();
    await owner.query(await fs.readFile(path.join(root,'scripts/local-auth.sql'),'utf8'));
    for(const migration of (await fs.readdir(path.join(root,'supabase/migrations'))).filter(name=>name.endsWith('.sql')).sort())await owner.query(await fs.readFile(path.join(root,'supabase/migrations',migration),'utf8'));
    for(const file of ['bff-auth.sql','local-auth-worker.sql','local-seed.sql'])await owner.query(await fs.readFile(path.join(root,'scripts',file),'utf8'));
    await owner.query("INSERT INTO sf_private.runtime_settings(singleton,provider_config_version,price_config_version,estimate_per_page_micros,daily_attempt_limit,budget_micros) VALUES(true,'local-fixture-v1','local-fixture-v1',10000,20,100000000)");
    pg.Pool=TrackingPool;
    const {handle}=await import('../../services/api/src/http.js');
    const cookies=new Map<string,string>();let csrf='';
    const send=async(route:string,method='GET',body?:unknown,headers:Record<string,string>={},useCookies=cookies)=>{
      const h:Record<string,string>={host:new URL(origin).host,cookie:[...useCookies].map(([key,value])=>`${key}=${value}`).join('; '),...headers};
      let payload:BodyInit|undefined;
      if(body instanceof Uint8Array)payload=new Uint8Array(body);else if(body!==undefined){payload=JSON.stringify(body);h['content-type']='application/json';}
      if(!['GET','HEAD'].includes(method)){h.origin=origin;h['x-csrf-token']=csrf;h['idempotency-key']=randomUUID();}
      const response=await handle(new Request(new URL(route,origin),{method,headers:h,body:payload}));
      for(const line of response.headers.getSetCookie()){const part=line.split(';')[0],at=part.indexOf('=');cookies.set(part.slice(0,at),part.slice(at+1));}
      const json=await response.json() as Json;
      return{status:response.status,data:json.data as Json,error:json.error as Json|undefined};
    };
    const expectStatus=(response:{status:number;error?:Json},expected:number,label:string)=>assert.equal(response.status,expected,`${label}: status=${response.status}, code=${response.error?.code??'none'}`);
    const publicConfig=await send('/v1/status');expectStatus(publicConfig,200,'public config');csrf=publicConfig.data.csrf_token;
    expectStatus(await send('/auth/local-fixture','POST',{identity:'parent-a'}),200,'fixture login');
    const profile=await send('/v1/me/bootstrap','POST',{display_name:'使い捨て削除試験'});expectStatus(profile,201,'bootstrap');const userId=profile.data.id;
    const household=await send('/v1/households','POST',{name:'使い捨て削除家庭',timezone:'Asia/Tokyo'});expectStatus(household,201,'household create');
    expectStatus(await send('/v1/me/consents/ai_processing','PUT',{accepted:true,notice_version:'p0-v1',provider_config_version:'local-fixture-v1'},{'if-match':'"1"'}),200,'synthetic consent');
    const value={type:'task',title:'削除される合成項目',description:'合成データ',scope:'household',child_ids:[],assignee_id:null,status:'open',date_mode:'date',due_date:'2027-04-21',due_time:null,start_date:null,end_date:null,start_at:null,end_at:null,timezone:'Asia/Tokyo',required_on:null,prepare_on:null,date_expression:'2027年4月21日',condition_text:'',amount_jpy:null,amount_basis:'not_applicable',payment_method_note:'',checklist:[],acknowledgements:{}};
    const item=await send('/v1/items','POST',{client_item_key:randomUUID(),value});expectStatus(item,201,'manual item');
    const bytes=await fs.readFile(path.join(root,'tests/fixtures/synthetic-notice.png')),fileKey=randomUUID();
    const document=await send('/v1/imports','POST',{client_document_key:randomUUID(),title:'削除される合成原本',files:[{client_file_key:fileKey,media_type:'image/png',byte_count:bytes.length}]});expectStatus(document,201,'import');
    const target=document.data.upload_targets[0];expectStatus(await send(target.upload_url,'PUT',bytes,target.headers),200,'raw upload');
    const rawKey=(await owner.query('SELECT upload_manifest->0->>\'object_key\' AS key FROM sf.documents WHERE id=$1',[document.data.document.id])).rows[0].key as string;
    const storage=new FilePrivateStorage(process.env.SF_STORAGE_PATH!);assert.equal(await storage.exists(rawKey),true);
    // Simulate a decoder crash after a private page write but before the corresponding DB registration.
    const orphan=`pages/${document.data.document.id}/${randomUUID()}.png`;await storage.put(orphan,bytesInput(bytes),bytes.length);
    const worker=new PgWorkerRepository(process.env.SF_WORKER_DATABASE_URL!);
    const deletion=async(target_type:'household'|'account',target_id:string)=>{
      const preview=await send('/v1/deletions/preview','POST',{target_type,target_id});expectStatus(preview,200,`${target_type} preview`);assert.equal(preview.data.requires_recent_auth,true);
      const missingProof=await send('/v1/deletions','POST',{preview_token:preview.data.preview_token,acknowledge_irreversible:true,recent_auth_token:null});assert.equal(missingProof.error?.code,'RECENT_AUTH_REQUIRED',`${target_type} requires recent authentication`);
      const proof=await send('/v1/auth/recent-proof','POST',{purpose:target_type==='household'?'household_delete':'account_delete',target_id});expectStatus(proof,200,`${target_type} proof`);
      const result=await send('/v1/deletions','POST',{preview_token:preview.data.preview_token,acknowledge_irreversible:true,recent_auth_token:proof.data.recent_auth_token});expectStatus(result,202,`${target_type} delete`);return result.data;
    };
    const householdDeletion=await deletion('household',household.data.id);
    expectStatus(await send(`/v1/items/${item.data.id}`),404,'household item hidden immediately');expectStatus(await send(`/v1/documents/${document.data.document.id}`),404,'household original hidden immediately');
    const householdPurge=await runMaintenance(worker,storage,path.join(directory,'separate-journal','deletion.jsonl'));assert.equal(householdPurge.pending,0);assert(householdPurge.completed>=1);
    assert.equal(await storage.exists(rawKey),false);assert.equal(await storage.exists(orphan),false);
    assert.equal((await owner.query('SELECT state FROM sf.deletion_jobs WHERE id=$1',[householdDeletion.id])).rows[0].state,'completed');
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM auth.users WHERE id=$1',[userId])).rows[0].n,1,'household deletion must preserve account until account deletion');
    const oldCookies=new Map(cookies);const accountDeletion=await deletion('account',userId);
    expectStatus(await send('/v1/me','GET',undefined,{},oldCookies),401,'old session denied before physical deletion');
    const accountPurge=await runMaintenance(worker,storage,path.join(directory,'separate-journal','deletion.jsonl'));assert.equal(accountPurge.pending,0);assert(accountPurge.completed>=1);
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM auth.users WHERE id=$1',[userId])).rows[0].n,0,'fixture Auth user physically deleted');
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM auth.sessions WHERE user_id=$1',[userId])).rows[0].n,0,'all fixture Auth sessions removed');
    assert.equal((await owner.query('SELECT state FROM sf.deletion_jobs WHERE id=$1',[accountDeletion.id])).rows[0].state,'completed');
    const tombstone=(await owner.query('SELECT state,auth_user_id,display_name FROM sf.profiles WHERE id=$1',[userId])).rows[0];assert.equal(tombstone.state,'deleted');assert.equal(tombstone.auth_user_id,null);assert.equal(tombstone.display_name,'削除済み');
    expectStatus(await send('/v1/me','GET',undefined,{},oldCookies),401,'old session remains denied after Auth erase');
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM auth.users')).rows[0].n,1,'separate fixture user B remains intact');
    const journal=await fs.readFile(path.join(directory,'separate-journal','deletion.jsonl'),'utf8');assert(journal.includes('"target_epoch"'));assert(!journal.includes(value.title));
    t.diagnostic('Disposable real PostgreSQL + actual Request/Response BFF: recent proof required; household access blocked immediately; raw + orphan page erased; account Auth/session physically erased; old cookie 401; unrelated fixture B preserved.');
  }finally{
    // Pool tracking is confined to this separate node:test process and prevents an idle Auth pool from surviving DB teardown.
    await Promise.allSettled(openedPools.map(pool=>pool.end()));pg.Pool=originalPool;
    await owner?.end();if(created)await admin.query(`DROP DATABASE ${database} WITH (FORCE)`);await admin.end();
    const resolved=path.resolve(directory);assert(resolved.startsWith(path.resolve(tmpdir())+path.sep)&&path.basename(resolved).startsWith('schoolflow-account-delete-'));await fs.rm(resolved,{recursive:true,force:true});
  }
});
