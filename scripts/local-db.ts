import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import pg from 'pg';
import {config,projectRoot} from '../packages/domain/config';
config();
if(process.env.SF_MODE!=='local')throw new Error('Local database command requires SF_MODE=local');
const uri=new URL(process.env.SF_ADMIN_DATABASE_URL!);
if(uri.hostname!=='127.0.0.1')throw new Error('Local database must use loopback');
const root=projectRoot();
// Use an ASCII junction for the Windows PostgreSQL native path. Data stays local.
const runtime=path.join(process.env.LOCALAPPDATA??os.tmpdir(),'SchoolFlow',createHash('sha256').update(root).digest('hex').slice(0,12));
await fs.mkdir(runtime,{recursive:true});
const junction=path.join(runtime,'project');
try {if(await fs.realpath(junction)!==await fs.realpath(root))throw new Error('Unexpected runtime junction target');}
catch(error:any) {if(error.code!=='ENOENT')throw error;await fs.symlink(root,junction,'junction');}
const native=path.join(junction,'node_modules','@embedded-postgres','windows-x64','native','bin');
const dir=path.join(junction,'.local','postgres');
await fs.mkdir(path.dirname(dir),{recursive:true});
function run(file:string,args:string[]) {
  return new Promise<void>((resolve,reject)=>{
    const child=spawn(path.join(native,file),args,{cwd:runtime,windowsHide:true,stdio:['ignore','pipe','pipe']});
    let out='';child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>out+=b);
    child.on('error',reject);
    child.on('exit',code=>{
      // Windows daemon descendants can retain inherited pipe handles even after
      // pg_ctl exits. Completion follows the controller, not those pipe handles.
      child.stdout.destroy();child.stderr.destroy();
      if(code===0)resolve();else reject(new Error(out||`${file} failed (${code})`));
    });
  });
}
if(process.argv.includes('--stop')) {
  await run('pg_ctl.exe',['-D',dir,'stop','-m','fast']);
  console.log('PostgreSQL stopped. Local data is preserved.');
  process.exit(0);
}
try {await fs.access(path.join(dir,'PG_VERSION'));} catch {
  const passwordFile=path.join(runtime,'init-password');
  await fs.writeFile(passwordFile,decodeURIComponent(uri.password)+'\n',{mode:0o600});
  try {await run('initdb.exe',['-D',dir,'--auth=scram-sha-256','--username=postgres',`--pwfile=${passwordFile}`,'--encoding=UTF8','--locale=C']);}
  finally {await fs.unlink(passwordFile);}
}
// pg_ctl creates a restricted Windows token when the launcher is elevated.
// Direct postgres.exe startup is rejected on hosted Windows administrator runners.
// Its -w readiness check also avoids depending on a localized log message.
await run('pg_ctl.exe',['-D',dir,'-l','NUL','-w','-t','60','-o',`-p ${uri.port} -h 127.0.0.1`,'start']);
try {
  const adminUrl=new URL(uri);adminUrl.pathname='/postgres';
  const client=new pg.Client({connectionString:adminUrl.toString()});
  try {
    await client.connect();
    if(!(await client.query("SELECT 1 FROM pg_database WHERE datname='schoolflow'")).rowCount)await client.query('CREATE DATABASE schoolflow');
  } finally {await client.end();}
} catch(error) {
  await run('pg_ctl.exe',['-D',dir,'stop','-m','fast']);
  throw error;
}
console.log('PostgreSQL ready at 127.0.0.1:'+uri.port+' (synthetic local data). Ctrl+C to stop.');
const keepAlive=setInterval(()=>{void fs.access(path.join(dir,'postmaster.pid')).catch(()=>clearInterval(keepAlive));},5000);
let stopping=false;
const stop=async()=>{if(stopping)return;stopping=true;try{await run('pg_ctl.exe',['-D',dir,'stop','-m','fast']);}finally{clearInterval(keepAlive);}};
process.on('SIGINT',()=>void stop());process.on('SIGTERM',()=>void stop());
