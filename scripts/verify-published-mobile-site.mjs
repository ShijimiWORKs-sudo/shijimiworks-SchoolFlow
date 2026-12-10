import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {chromium} from '@playwright/test';

const base='https://shijimiworks-sudo.github.io/shijimiworks-SchoolFlow/';
const expected=JSON.parse(await fs.readFile('.local/pages-preview/release.json','utf8'));
const files=[];
for(const file of ['','styles.css','icon.png','release.json','SchoolFlow-preview.apk']){
  const response=await fetch(base+file,{signal:AbortSignal.timeout(180_000)});
  assert.equal(response.status,200,`${file}: HTTP ${response.status}`);
  assert.equal(new URL(response.url).protocol,'https:');
  const bytes=Buffer.from(await response.arrayBuffer());
  assert(bytes.length>0);
  const sha256=createHash('sha256').update(bytes).digest('hex');
  const local=await fs.readFile('.local/pages-preview/'+(file||'index.html'));
  assert.equal(sha256,createHash('sha256').update(local).digest('hex'),`${file}: published bytes differ`);
  files.push({file:file||'index.html',status:response.status,bytes:bytes.length,sha256});
}
const browser=await chromium.launch();const errors=[];
try{
  const page=await browser.newPage({viewport:{width:390,height:844},acceptDownloads:true});
  page.on('pageerror',error=>errors.push(error.message));
  page.on('requestfailed',request=>errors.push(request.url()));
  await page.goto(base,{waitUntil:'networkidle'});
  assert.equal(await page.locator('h1').count(),1);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  const pending=page.waitForEvent('download',{timeout:180_000});
  await page.locator('a.download').click();const download=await pending;
  assert.equal(download.suggestedFilename(),'SchoolFlow-preview.apk');
  const hash=createHash('sha256');
  for await(const chunk of await download.createReadStream())hash.update(chunk);
  assert.equal(hash.digest('hex'),expected.sha256);
  assert.deepEqual(errors,[]);
  await page.screenshot({path:'docs/validation/2026-12-11/pages-published.png',fullPage:true});
}finally{await browser.close();}
const result={status:'PASS',checked_at:new Date().toISOString(),url:base,source_commit:expected.source_commit,apk_sha256:expected.sha256,files,browser:{width:390,apk_download:'PASS',errors}};
await fs.writeFile('docs/validation/2026-12-11/40-published.json',JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify(result,null,2));
