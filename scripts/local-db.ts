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
    child.on('error',reject);child.on('close',code=>code===0?resolve():reject(new Error(out)));
  });
}
try {await fs.access(path.join(dir,'PG_VERSION'));} catch {
  const passwordFile=path.join(runtime,'init-password');
  await fs.writeFile(passwordFile,decodeURIComponent(uri.password)+'\n',{mode:0o600});
  try {await run('initdb.exe',['-D',dir,'--auth=scram-sha-256','--username=postgres',`--pwfile=${passwordFile}`,'--encoding=UTF8','--locale=C']);}
  finally {await fs.unlink(passwordFile);}
}
const server=spawn(path.join(native,'postgres.exe'),['-D',dir,'-p',uri.port,'-h','127.0.0.1'],{cwd:runtime,windowsHide:true,stdio:['ignore','ignore','pipe']});
server.on('error',error=>{console.error(error.message);process.exitCode=1;});
let ready=false;
server.stderr.on('data',b=>{if(b.toString().includes('ready to accept connections'))ready=true;});
for(let i=0;i<100&&!ready;i++)await new Promise(r=>setTimeout(r,100));
if(!ready)throw new Error('PostgreSQL did not start; check port 55432');
const adminUrl=new URL(uri);adminUrl.pathname='/postgres';
const client=new pg.Client({connectionString:adminUrl.toString()});await client.connect();
if(!(await client.query("SELECT 1 FROM pg_database WHERE datname='schoolflow'")).rowCount)await client.query('CREATE DATABASE schoolflow');
await client.end();
console.log('PostgreSQL ready at 127.0.0.1:'+uri.port+' (synthetic local data). Ctrl+C to stop.');
let stopping=false;
const stop=async()=>{if(stopping)return;stopping=true;await run('pg_ctl.exe',['-D',dir,'stop','-m','fast']);};
process.on('SIGINT',stop);process.on('SIGTERM',stop);
server.on('close',code=>{process.exitCode=code??0;});
