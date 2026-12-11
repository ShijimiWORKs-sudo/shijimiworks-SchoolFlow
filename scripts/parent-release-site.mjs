// Prepare, test and publish the verified parent APK beside the existing demo.
// Usage: node scripts/parent-release-site.mjs prepare <artifact-directory>
//        node scripts/parent-release-site.mjs test|publish|verify
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {chromium} from '@playwright/test';

const repo='ShijimiWORKs-sudo/shijimiworks-SchoolFlow';
const publicBase='https://shijimiworks-sudo.github.io/shijimiworks-SchoolFlow/parent-beta/';
const directory=path.resolve('.local/parent-release-site');
const evidence='docs/test-logs/parent-beta/';
const run=(exe,args,options={})=>execFileSync(exe,args,{encoding:'utf8',windowsHide:true,...options}).trim();
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const write=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');
const escape=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const mappings={'PARENT_CALENDAR_SETUP.md':'calendar.html','PARENT_TEST_QUESTIONNAIRE.md':'questionnaire.html','PARENT_TEST_GUIDE.md':'guide.html'};
const allowed=['SchoolFlow-parent-beta.apk','PARENT_TEST_GUIDE.pdf','index.html','guide.html','calendar.html','questionnaire.html','styles.css','release.json',...['home','scan','review','settings'].map(name=>'parent-screenshots/'+name+'.png')].sort();
const css=':root{font-family:system-ui,sans-serif;color:#17352d;background:#f2f7f4;line-height:1.8}body{margin:0}main{max-width:760px;margin:auto;padding:26px 20px 70px}h1{font-size:1.9rem;line-height:1.4}h2{margin-top:2rem;font-size:1.3rem}a{color:#145e47;overflow-wrap:anywhere}a:focus{outline:3px solid #ad6a00}p{overflow-wrap:anywhere}.download{display:block;background:#165f48;color:white;padding:18px;border-radius:14px;text-align:center;font-weight:700;text-decoration:none;margin:24px 0}nav{display:flex;gap:16px;flex-wrap:wrap}img{display:block;max-width:min(100%,360px);height:auto;margin:24px auto}table{border-collapse:collapse;width:100%;font-size:.95rem}td,th{border:1px solid #9fb6a9;padding:8px;text-align:left;overflow-wrap:anywhere}.notice{background:#fff4d7;border-left:5px solid #a46b00;padding:16px}footer{margin-top:3rem;font-size:.85rem}';
function inline(text){return escape(text).replace(/\[([^\]]+)\]\(([^)]+)\)/g,(_,label,url)=>{const target=mappings[url]??url;return /^(https:\/\/|[a-zA-Z0-9_.\/-]+$)/.test(target)?`<a href="${target}">${label}</a>`:label;}).replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>').replace(/`([^`]+)`/g,'<code>$1</code>');}
function markdown(text){return text.trim().split(/\r?\n\s*\r?\n/).map(block=>{
  const picture=block.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);if(picture){assert(/^parent-screenshots\/[a-z]+\.png$/.test(picture[2]));return `<figure><img src="${picture[2]}" alt="${escape(picture[1])}"><figcaption>${escape(picture[1])}</figcaption></figure>`;}
  if(block.startsWith('# '))return `<h1>${inline(block.slice(2))}</h1>`;
  if(block.startsWith('## '))return `<h2>${inline(block.slice(3))}</h2>`;
  if(block.startsWith('|'))return '<table>'+block.split(/\r?\n/).filter(line=>!/^\|[\s:|-]+\|$/.test(line)).map((line,index)=>'<tr>'+line.split('|').slice(1,-1).map(cell=>`<${index?'td':'th'}>${inline(cell.trim())}</${index?'td':'th'}>`).join('')+'</tr>').join('')+'</table>';
  if(/^\d+\. /.test(block))return '<ol>'+block.split(/\r?\n/).map(line=>'<li>'+inline(line.replace(/^\d+\. /,''))+'</li>').join('')+'</ol>';
  if(/^- /.test(block))return '<ul>'+block.split(/\r?\n/).map(line=>'<li>'+inline(line.replace(/^- /,''))+'</li>').join('')+'</ul>';
  return '<p>'+block.split(/\r?\n/).map(inline).join('<br>')+'</p>';
}).join('\n');}
const documentTitles={'PARENT_TEST_GUIDE.md':'保護者向けの使い方','PARENT_CALENDAR_SETUP.md':'家族のカレンダーを準備','PARENT_TEST_QUESTIONNAIRE.md':'感想・評価'};
const page=(title,body)=>`<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>${escape(title)} | SchoolFlow</title><link rel="stylesheet" href="styles.css"></head><body><main><nav><a href="index.html">ダウンロード</a><a href="guide.html">使い方</a><a href="calendar.html">共有の準備</a></nav>${body}<footer>SchoolFlow 保護者向けテスト版 · 2026年12月11日<br>実際の学校プリントや個人情報を開発者へ送る必要はありません。</footer></main></body></html>`;
function gate(){const value=read(evidence+'release-gate.json');assert.equal(value.status,'PASS');assert.equal(value.application_source_identical,true);assert.equal(value.real_document_safety_gate,'PASS');for(const key of ['source_commit','native_test_commit'])assert(/^[a-f0-9]{40}$/.test(value[key]));for(const key of ['build_run','native_run','regression_run'])assert(Number.isSafeInteger(value[key])&&value[key]>0);return value;}
function checkProvenance(value){
  const verifyRun=(id,sha,name,workflow)=>{
    const result=JSON.parse(run('gh',['api',`repos/${repo}/actions/runs/${id}`]));
    assert.equal(result.conclusion,'success');assert.equal(result.status,'completed');
    assert.equal(result.head_sha,sha);assert.equal(result.head_branch,'work/schoolflow-parent-beta');
    assert.equal(result.head_repository.full_name.toLowerCase(),repo.toLowerCase());
    assert.equal(result.name,name);assert.equal(result.path,workflow);
  };
  verifyRun(value.build_run,value.source_commit,'SchoolFlow parent beta','.github/workflows/parent-beta.yml');
  verifyRun(value.native_run,value.native_test_commit,'Run pinned parent beta native checks','.github/workflows/parent-beta-native-launch.yml');
  verifyRun(value.regression_run,value.source_commit,'SchoolFlow Windows checks','.github/workflows/check.yml');
  run('git',['diff','--exit-code',value.source_commit,'HEAD','--','apps/mobile','packages/domain','package.json','package-lock.json']);
  run('git',['diff','--exit-code',value.source_commit,value.native_test_commit,'--','apps/mobile','packages/domain','package.json','package-lock.json']);
}
const command=process.argv[2];
if(command==='prepare'){
  const approved=gate();checkProvenance(approved);
  const artifact=path.resolve(process.argv[3]);const verification=read(path.join(artifact,'verification.json'));
  const apk=fs.readFileSync(path.join(artifact,'SchoolFlow-parent-beta.apk'));
  assert.equal(verification.status,'PASS');assert.equal(verification.source_commit,approved.source_commit);
  assert.equal(hash(apk),verification.apk_sha256);assert.equal(hash(apk),approved.apk_sha256);
  const pdfReview=read(evidence+'guide-pdf-review.json');
  assert.equal(pdfReview.status,'PASS');assert.equal(pdfReview.allPagesVisuallyReviewed,true);
  assert.equal(hash(fs.readFileSync('docs/PARENT_TEST_GUIDE.pdf')),pdfReview.sha256);
  assert.equal(hash(fs.readFileSync('docs/PARENT_TEST_GUIDE.md','utf8').replaceAll('\r\n','\n')),pdfReview.markdownNormalizedSha256);
  const pictures=read(evidence+'guide-screenshots.json');
  assert.equal(pictures.sourceCommit,approved.source_commit);assert.equal(pictures.syntheticOnly,true);
  for(const name of ['home.png','scan.png','review.png','settings.png'])
    assert.equal(hash(fs.readFileSync('docs/parent-screenshots/'+name)),pictures.screenshots.find(item=>item.name===name)?.sha256);
  fs.mkdirSync(directory,{recursive:true});fs.mkdirSync(path.join(directory,'parent-screenshots'),{recursive:true});
  fs.writeFileSync(path.join(directory,'SchoolFlow-parent-beta.apk'),apk);
  for(const [source,destination] of Object.entries(mappings)){
    const text=fs.readFileSync('docs/'+source,'utf8');assert(!text.includes('掲載予定'));
    fs.writeFileSync(path.join(directory,destination),page(documentTitles[source],markdown(text)));
  }
  fs.copyFileSync('docs/PARENT_TEST_GUIDE.pdf',path.join(directory,'PARENT_TEST_GUIDE.pdf'));
  for(const file of ['home.png','scan.png','review.png','settings.png'])fs.copyFileSync('docs/parent-screenshots/'+file,path.join(directory,'parent-screenshots',file));
  fs.writeFileSync(path.join(directory,'styles.css'),css);
  fs.writeFileSync(path.join(directory,'index.html'),page('Androidテスト版',`<h1>プリントを、家族の予定へ。</h1><p>SchoolFlow 保護者向けAndroidテスト版です。学校プリントをスマートフォン内で読み取り、確認した予定だけを選んだカレンダーへ登録します。</p><p class="notice">まず架空のお試し用プリントで操作を確かめてください。家族の端末・Google共有カレンダー・LINEへの反映は、各家庭で確認が必要です。iPhone用アプリの配布は準備中です。</p><a class="download" href="SchoolFlow-parent-beta.apk" download>Android版をダウンロード<br>約${Math.round(apk.length/1000000)} MB · ${escape(verification.version_name)}</a><p>Android 7.0以降・64bit対応端末向け。アプリは開発用PCにつながず起動できます。機種によって利用できない場合があります。</p><h2>はじめに</h2><ol><li>ダウンロードしたファイルを開き、インストールします。</li><li>必要な場合だけ、このブラウザーからのインストールを許可します。完了後は許可を元に戻します。</li><li>SchoolFlowを開き、説明を読んで「確認して始める」を押します。</li><li>「プリントを読み取る」からお試し用プリントを選びます。</li></ol><p>更新時はアンインストールせず、新しいファイルを開いて上書きします。アンインストールすると端末内の保存内容を失います。</p><nav><a href="guide.html">画面付きの使い方</a><a href="PARENT_TEST_GUIDE.pdf">説明書PDF</a><a href="calendar.html">家族のカレンダーを準備</a><a href="questionnaire.html">感想・評価</a></nav><h2>保存と共有</h2><p>資料と読み取った文章は端末内で暗号化して保存します。外部の読み取りサービスへ送りません。カレンダーへ登録した内容はGoogleなどへ同期され、共有相手に見える場合があります。予定名や補足に不要な個人情報を入れないでください。</p><details><summary>ファイルの確認情報</summary><p>SHA256: ${verification.apk_sha256}</p><p>対象ソース: ${verification.source_commit}</p><a href="release.json">検証済みファイル情報</a></details>`));
  write(path.join(directory,'release.json'),{version:verification.version_name,versionCode:verification.version_code,sourceCommit:verification.source_commit,apkSha256:verification.apk_sha256,apkBytes:apk.length,certificateSha256:verification.signer.certificate_sha256,nativeTestRun:approved.native_run,physicalDeviceTested:false,googleFamilySyncTested:false,iosSignedBuildAvailable:false});
  console.log(directory);
}else if(command==='test'||command==='verify'){
  const manifest=read(path.join(directory,'release.json'));let server;let base=publicBase;
  if(command==='test'){server=http.createServer((req,res)=>{const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname).slice(1)||'index.html';const file=path.resolve(directory,name);if(!file.startsWith(directory+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404).end();return;}res.setHeader('Content-Type',file.endsWith('.html')?'text/html; charset=utf-8':file.endsWith('.css')?'text/css':file.endsWith('.pdf')?'application/pdf':file.endsWith('.png')?'image/png':'application/octet-stream');fs.createReadStream(file).pipe(res);});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base=`http://127.0.0.1:${server.address().port}/`;}
  const browser=await chromium.launch();const errors=[];const files=[];
  try{
    const context=await browser.newContext({viewport:{width:390,height:844},acceptDownloads:true});const tab=await context.newPage();tab.on('pageerror',error=>errors.push(error.message));
    for(const file of ['index.html','guide.html','calendar.html','questionnaire.html']){await tab.goto(base+file,{waitUntil:'networkidle'});assert.equal(await tab.locator('h1').count(),1);assert(await tab.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),file+' horizontal overflow');}
    await tab.goto(base);const pending=tab.waitForEvent('download');await tab.locator('a.download').click();const download=await pending;const digest=createHash('sha256');for await(const chunk of await download.createReadStream())digest.update(chunk);assert.equal(digest.digest('hex'),manifest.apkSha256);
    await tab.screenshot({path:evidence+(command==='test'?'pages-local.png':'pages-published.png'),fullPage:true});
    for(const file of fs.readdirSync(directory,{recursive:true}).filter(name=>fs.statSync(path.join(directory,name)).isFile())){const response=await fetch(base+file.replaceAll('\\','/'),{signal:AbortSignal.timeout(180000)});assert.equal(response.status,200,file);const bytes=Buffer.from(await response.arrayBuffer());assert.equal(hash(bytes),hash(fs.readFileSync(path.join(directory,file))),file);files.push({file,bytes:bytes.length,sha256:hash(bytes)});}
    assert.deepEqual(errors,[]);write(evidence+(command==='test'?'pages-local.json':'pages-published.json'),{status:'PASS',url:base,apk_sha256:manifest.apkSha256,source_commit:manifest.sourceCommit,files,errors});
  }finally{await browser.close();if(server)await new Promise(resolve=>server.close(resolve));}
}else if(command==='publish'){
  assert.equal(run('git',['status','--porcelain']),'','Commit source and evidence before publication');const approved=gate();checkProvenance(approved);
  const manifest=read(path.join(directory,'release.json'));const tested=read(evidence+'pages-local.json');assert.equal(tested.status,'PASS');assert.equal(tested.apk_sha256,approved.apk_sha256);assert.equal(manifest.sourceCommit,approved.source_commit);
  const actual=fs.readdirSync(directory,{recursive:true}).filter(name=>fs.statSync(path.join(directory,name)).isFile()).sort();assert.deepEqual(actual.map(name=>name.replaceAll('\\','/')).sort(),allowed);assert.deepEqual(actual,tested.files.map(file=>file.file).sort());for(const file of tested.files)assert.equal(hash(fs.readFileSync(path.join(directory,file.file))),file.sha256);
  run('git',['fetch','origin','gh-pages']);const parent=run('git',['rev-parse','origin/gh-pages']);const index=path.resolve('.local/parent-release.index');assert(!fs.existsSync(index));const env={...process.env,GIT_INDEX_FILE:index};let commit;
  try{run('git',['read-tree',parent],{env});const previous=run('git',['ls-tree','-r','--name-only',parent,'--','parent-beta/']).split('\n').filter(Boolean);for(const file of previous)run('git',['update-index','--force-remove','--',file],{env});for(const file of actual){const blob=run('git',['hash-object','-w',path.join(directory,file)]);run('git',['update-index','--add','--cacheinfo',`100644,${blob},parent-beta/${file.replaceAll('\\','/')}`],{env});}const tree=run('git',['write-tree'],{env});assert.deepEqual(run('git',['ls-tree','-r','--name-only',tree,'--','parent-beta/']).split('\n').filter(Boolean).sort(),allowed.map(file=>'parent-beta/'+file).sort());const changed=run('git',['diff-tree','--no-commit-id','--name-only','-r',parent,tree]).split('\n').filter(Boolean);assert(changed.every(file=>file.startsWith('parent-beta/')));commit=run('git',['commit-tree',tree,'-p',parent],{input:`publish: verified parent beta ${manifest.version}\n\nEvidence commit: ${run('git',['rev-parse','HEAD'])}\nAPK SHA256: ${approved.apk_sha256}\n`});run('git',['push','origin',`${commit}:refs/heads/gh-pages`]);}finally{if(fs.existsSync(index))fs.unlinkSync(index);}
  console.log(JSON.stringify({pagesCommit:commit,url:publicBase,apkSha256:approved.apk_sha256},null,2));
}else throw new Error('Expected prepare, test, publish or verify');
