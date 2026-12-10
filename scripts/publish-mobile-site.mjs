import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
const repo='ShijimiWORKs-sudo/shijimiworks-SchoolFlow';
const run=(exe,args,options={})=>execFileSync(exe,args,{encoding:'utf8',windowsHide:true,...options}).trim();
if(run('git',['status','--porcelain']))throw new Error('Commit review, test evidence and source before publishing.');
const reviewCommit=run('git',['rev-parse','HEAD']);
const directory=path.resolve('.local/pages-preview');
const manifest=JSON.parse(fs.readFileSync(path.join(directory,'release.json'),'utf8'));
run('git',['diff','--exit-code',manifest.source_commit,reviewCommit,'--','apps/mobile','packages/domain','package.json','package-lock.json','scripts/verify-mobile-apk.py']);
const tests=JSON.parse(fs.readFileSync('docs/validation/2026-12-11/30-pages-browser.json','utf8'));
const gate=JSON.parse(fs.readFileSync('docs/validation/2026-12-11/release-gate.json','utf8'));
const apk=fs.readFileSync(path.join(directory,'SchoolFlow-preview.apk'));
if(createHash('sha256').update(apk).digest('hex')!==manifest.sha256||tests.status!=='PASS'||tests.apkDownloadHash!==manifest.sha256||gate.status!=='PASS'||gate.native_workflow_conclusion!=='success'||gate.p0_workflow_conclusion!=='success'||gate.source_commit!==manifest.source_commit||gate.apk_sha256!==manifest.sha256)throw new Error('Release/test provenance gate did not pass.');
const nativeRun=JSON.parse(run('gh',['run','view',String(gate.native_workflow_run),'--repo',repo,'--json','headSha,conclusion']));
if(nativeRun.headSha!==gate.native_test_commit||nativeRun.conclusion!=='success')throw new Error('GitHub native workflow is not successful for this test commit.');
run('git',['diff','--exit-code',manifest.source_commit,gate.native_test_commit,'--','apps/mobile','packages/domain','package.json','package-lock.json','scripts/verify-mobile-apk.py']);
const allowed=['.nojekyll','index.html','styles.css','icon.png','SchoolFlow-preview.apk','release.json'];
if(JSON.stringify(fs.readdirSync(directory).sort())!==JSON.stringify([...allowed].sort()))throw new Error('Unexpected publication file');
const index=path.resolve('.local/pages-publish.index');if(fs.existsSync(index))throw new Error('Temporary publish index already exists; inspect before retry.');
const env={...process.env,GIT_INDEX_FILE:index};let commit;
try{
  run('git',['read-tree','--empty'],{env});
  for(const name of allowed){const blob=run('git',['hash-object','-w',path.join(directory,name)]);run('git',['update-index','--add','--cacheinfo',`100644,${blob},${name}`],{env});}
  const tree=run('git',['write-tree'],{env});
  const remote=run('git',['ls-remote','--heads','origin','gh-pages']).split(/\s/)[0];
  if(remote)run('git',['fetch','origin','gh-pages']);
  const args=['commit-tree',tree,...(remote?['-p',remote]:[])];
  commit=run('git',args,{input:`publish: verified Android build ${manifest.build}\n\nReview and evidence commit: ${reviewCommit}\nAPK source commit: ${manifest.source_commit}\nAPK SHA256: ${manifest.sha256}\n`});
  run('git',['push','origin',`${commit}:refs/heads/gh-pages`]);
}finally{if(fs.existsSync(index))fs.unlinkSync(index);}
const queried=spawnSync('gh',['api',`repos/${repo}/pages`],{encoding:'utf8',windowsHide:true});
let site;
if(queried.status===0){site=JSON.parse(queried.stdout);if(site.source?.branch!=='gh-pages')throw new Error('Existing Pages source differs; publication branch pushed but source was not changed.');}
else if(JSON.parse(queried.stdout).status==='404')site=JSON.parse(run('gh',['api','--method','POST',`repos/${repo}/pages`,'--input','-'],{input:JSON.stringify({build_type:'legacy',source:{branch:'gh-pages',path:'/'}})}));
else throw new Error('Unable to inspect Pages configuration.');
console.log(JSON.stringify({reviewCommit,pagesCommit:commit,site:site.html_url,apkSha256:manifest.sha256},null,2));
