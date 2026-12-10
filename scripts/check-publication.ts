import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import {parse} from 'dotenv';
const git=(args:string[])=>execFileSync('git',args,{maxBuffer:20_000_000,windowsHide:true});
const files=git(['ls-files','-z']).toString('utf8').split('\0').filter(Boolean);
const forbidden=files.filter(f=>/(^|\/)(node_modules|\.local|\.venv|\.next|test-results)(\/|$)/.test(f)||/(^|\/)\.env(?:$|\.(?!example$))/.test(f));
const env=fs.existsSync('.env')?parse(fs.readFileSync('.env')):{};
const secrets=Object.entries(env).filter(([k,v])=>/SECRET|TOKEN|PASSWORD|API_KEY|DATABASE_URL|SERVICE_ROLE_KEY/.test(k)&&v.length>=20).map(([,v])=>v);
const leaked:string[]=[];
for(const file of files){if(/\.(png|jpg|pdf)$/.test(file))continue;const text=git(['show',`:${file}`]).toString('utf8');if(secrets.some(secret=>text.includes(secret))||/^-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----$/m.test(text))leaked.push(file);}
if(forbidden.length||leaked.length){console.error(JSON.stringify({forbidden_files:forbidden,secret_matches:leaked}));process.exitCode=1;}
else console.log(`Publication check PASS: ${files.length} explicitly tracked files; no local secret values, runtime data or dependency directories.`);
