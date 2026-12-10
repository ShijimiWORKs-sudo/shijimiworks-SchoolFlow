import fs from 'node:fs/promises';
import {createWriteStream} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:net';
import {spawn,type ChildProcess} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {parse} from 'dotenv';
import pg from 'pg';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const target=process.argv[2]??'all';
if(!['api','e2e','all'].includes(target))throw new Error('Expected api, e2e or all');
const base={...parse(await fs.readFile(path.join(root,'.env'),'utf8')),...process.env};
if(base.SF_MODE!=='local')throw new Error('Integration tests require explicit synthetic local mode');
const database=`sf_integration_${Date.now()}_${randomUUID().slice(0,8)}`;
if(!/^sf_integration_\d+_[a-f0-9]{8}$/.test(database))throw new Error('Invalid owned database name');
const databaseKeys=['SF_ADMIN_DATABASE_URL','SF_API_DATABASE_URL','SF_AUTH_DATABASE_URL','SF_WORKER_DATABASE_URL'] as const;
const env:NodeJS.ProcessEnv={...base};
for(const key of databaseKeys){
  if(!base[key])throw new Error(`Missing ${key}`);
  const uri=new URL(base[key]!);
  if(!['127.0.0.1','localhost','[::1]'].includes(uri.hostname))throw new Error('Integration database server must use loopback');
  uri.pathname='/'+database;env[key]=uri.toString();
}
const ownerBase=path.resolve(root,'.local','integration');
const ownedDirectory=path.join(ownerBase,database);
const logDirectory=path.join(root,'test-results','integration',database);
const children=new Set<ChildProcess>();
const logs:ReturnType<typeof createWriteStream>[]=[];
const abort=new AbortController();
for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>abort.abort(new Error('Integration test interrupted')));

async function freePort(){
  const server=createServer();
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const address=server.address();
  if(!address||typeof address==='string')throw new Error('Unable to allocate loopback port');
  const port=address.port;
  await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  return port;
}
function launch(label:string,args:string[],background=false){
  const child=spawn(process.execPath,args,{cwd:root,env,windowsHide:true,stdio:background?['ignore','pipe','pipe']:'inherit'});
  children.add(child);
  const done=new Promise<number>((resolve,reject)=>{child.once('error',reject);child.once('close',code=>resolve(code??1));});
  // Background failures are inspected by readiness checks, without unhandled rejection.
  void done.catch(()=>undefined);
  if(background){
    const log=createWriteStream(path.join(logDirectory,`${label}.log`));logs.push(log);
    child.stdout!.pipe(log,{end:false});child.stderr!.pipe(log,{end:false});
  }
  return {child,done,label};
}
async function command(label:string,args:string[],timeoutMs=300_000){
  console.log(`[integration] ${label}`);
  const process=launch(label,args);
  const code=await Promise.race([
    process.done,
    delay(timeoutMs,undefined,{signal:abort.signal,ref:false}).then(()=>{throw new Error(`${label} timed out`);})
  ]);
  if(code!==0)throw new Error(`${label} failed with exit ${code}`);
}
async function ready(url:string,process:ReturnType<typeof launch>){
  const deadline=Date.now()+60_000;
  while(Date.now()<deadline){
    abort.signal.throwIfAborted();
    if(process.child.exitCode!==null||process.child.signalCode!==null)throw new Error(`${process.label} exited before readiness; see ${logDirectory}`);
    try{
      const response=await fetch(url,{signal:AbortSignal.any([abort.signal,AbortSignal.timeout(1500)])});
      if(response.ok)return;
    }catch{abort.signal.throwIfAborted();}
    await delay(250,undefined,{signal:abort.signal});
  }
  throw new Error(`${process.label} readiness timed out; see ${logDirectory}`);
}
async function stopOwned(child:ChildProcess){
  if(child.exitCode!==null||child.signalCode!==null||!child.pid)return;
  if(process.platform==='win32'){
    await new Promise<void>((resolve,reject)=>{
      const killer=spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{stdio:'ignore',windowsHide:true});
      killer.once('error',reject);killer.once('close',()=>resolve());
    });
  }else{
    child.kill('SIGTERM');
    await Promise.race([new Promise<void>(resolve=>child.once('close',()=>resolve())),delay(5000)]);
    if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
  }
  if(child.exitCode===null&&child.signalCode===null)await new Promise<void>(resolve=>child.once('close',()=>resolve()));
}

const admin=new pg.Client({connectionString:base.SF_ADMIN_DATABASE_URL,connectionTimeoutMillis:5000});
let connected=false,created=false,ownedDirectoryCreated=false;
try{
  await admin.connect();connected=true;
  await admin.query(`CREATE DATABASE ${database}`);created=true;
  await fs.mkdir(ownerBase,{recursive:true});await fs.mkdir(ownedDirectory);ownedDirectoryCreated=true;
  await fs.mkdir(logDirectory,{recursive:true});
  const webPort=await freePort();let workerPort=await freePort();while(workerPort===webPort)workerPort=await freePort();
  const origin=`http://127.0.0.1:${webPort}`,workerOrigin=`http://127.0.0.1:${workerPort}`;
  Object.assign(env,{
    SF_APP_ORIGIN:origin,SF_TEST_APP_ORIGIN:origin,SF_TEST_EXTERNAL_SERVER:'1',
    SF_WORKER_URL:workerOrigin,SF_WORKER_PORT:String(workerPort),SF_WORKER_TOKEN:randomBytes(32).toString('hex'),
    SF_COOKIE_SECRET:randomBytes(32).toString('hex'),SF_STORAGE_PATH:path.join(ownedDirectory,'storage'),
    SF_DELETION_JOURNAL_PATH:path.join(ownedDirectory,'journal','deletion.jsonl'),
    SF_PROVIDER_CONFIG_VERSION:'local-fixture-v1',SF_PROVIDER_REGION:'local-only',
    SF_FIXTURE_MANIFEST:path.join(root,'tests/fixtures/fixture-manifest.json'),
    SF_EXTRACTION_SCHEMA:path.join(root,'packages/contracts/design/contracts/extraction.schema.json'),
    NEXT_TELEMETRY_DISABLED:'1'
  });
  console.log(`[integration] isolated database ${database}; web ${webPort}; worker ${workerPort}`);
  await command('migrate',['--import','tsx','scripts/migrate.ts']);
  await command('production build',['node_modules/next/dist/bin/next','build','apps/web','--webpack']);
  const worker=launch('worker',['--import','tsx','services/worker/src/main.ts'],true);
  const web=launch('web',['node_modules/next/dist/bin/next','start','apps/web','--hostname','127.0.0.1','--port',String(webPort)],true);
  await Promise.all([ready(workerOrigin+'/health',worker),ready(origin+'/v1/status',web)]);
  if(target==='api'||target==='all'){
    const files=(await fs.readdir(path.join(root,'tests/api'))).filter(name=>name.endsWith('.test.ts')).sort().map(name=>'tests/api/'+name);
    await command('API tests',['--import','tsx','--test',...files]);
  }
  if(target==='e2e'||target==='all')await command('browser tests',['node_modules/@playwright/test/cli.js','test',...process.argv.slice(3)]);
}catch(error){
  console.error(`[integration] ${error instanceof Error?error.message:'failed'}`);process.exitCode=1;
}finally{
  const stopped=await Promise.allSettled([...children].map(stopOwned));
  if(stopped.some(result=>result.status==='rejected')){console.error('[integration] owned process cleanup failed');process.exitCode=1;}
  await Promise.all(logs.map(log=>new Promise<void>(resolve=>log.end(resolve))));
  try{if(created)await admin.query(`DROP DATABASE ${database} WITH (FORCE)`);}
  catch{console.error(`[integration] failed to drop owned database ${database}`);process.exitCode=1;}
  finally{if(connected)await admin.end();}
  if(ownedDirectoryCreated){
    // Verify the actual target is exactly the generated child of the intended root.
    const workspace=await fs.realpath(root),parent=await fs.realpath(ownerBase),targetPath=await fs.realpath(ownedDirectory);
    const relativeParent=path.relative(workspace,parent);
    if(relativeParent==='..'||relativeParent.startsWith('..'+path.sep)||path.isAbsolute(relativeParent)||targetPath!==path.join(parent,database)||path.dirname(targetPath)!==parent)throw new Error('Refusing cleanup outside owned integration directory');
    await fs.rm(targetPath,{recursive:true,force:true,maxRetries:3,retryDelay:200});
  }
  console.log(`[integration] owned resources cleaned; logs: ${logDirectory}`);
}
