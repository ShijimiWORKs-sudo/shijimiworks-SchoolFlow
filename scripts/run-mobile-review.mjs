import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
const output=path.resolve('docs/validation/2026-12-11');fs.mkdirSync(output,{recursive:true});
const npm=process.env.npm_execpath;if(!npm)throw new Error('Run with npm run review:mobile');
const checks=['contracts','lint','typecheck','mobile:typecheck','mobile:sdk-check','test','mobile:test','mobile:assets','mobile:boundary','mobile:export','test:db','test:integration'];
const results=[];
for(const [index,name] of checks.entries()){
  const start=new Date().toISOString();const result=spawnSync(process.execPath,[npm,'run',name],{encoding:'utf8',windowsHide:true,maxBuffer:30_000_000,env:{...process.env,NO_COLOR:'1',EXPO_NO_DOTENV:'1'}});
  const log=`command: npm run ${name}\nstarted: ${start}\nexit: ${result.status}\n${result.stdout??''}${result.stderr??''}`.replace(/\u001b\[[0-9;]*m/g,'');
  const filename=`${String(index+10).padStart(2,'0')}-${name.replaceAll(':','-')}.txt`;fs.writeFileSync(path.join(output,filename),log);
  results.push({command:`npm run ${name}`,exit:result.status,log:filename,started:start,finished:new Date().toISOString()});
  fs.writeFileSync(path.join(output,'checks.json'),JSON.stringify(results,null,2)+'\n');
  console.log(`${name}: ${result.status===0?'PASS':'FAIL'}`);
  if(result.status!==0){process.exitCode=1;break;}
}
