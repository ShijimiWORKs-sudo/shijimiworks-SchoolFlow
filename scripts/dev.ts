import {spawn} from 'node:child_process';
import path from 'node:path';
import {config} from '../packages/domain/config';
const env=config();
const children=[
 spawn(process.execPath,['--import','tsx',path.join(env.root,'services/worker/src/main.ts')],{cwd:env.root,stdio:'inherit',windowsHide:true}),
 spawn(process.execPath,[path.join(env.root,'node_modules/next/dist/bin/next'),'dev',path.join(env.root,'apps/web'),'--hostname','127.0.0.1'],{cwd:env.root,stdio:'inherit',windowsHide:true})
];
let closing=false;
function stop(){if(closing)return; closing=true;for(const child of children){if(process.platform==='win32'&&child.pid)spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{stdio:'ignore',windowsHide:true});else child.kill();}}
for(const child of children)child.on('exit',code=>{stop();process.exitCode=code??1;});
process.on('SIGINT',stop);process.on('SIGTERM',stop);
