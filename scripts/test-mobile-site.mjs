import fs from 'node:fs/promises';
import {createServer} from 'node:http';
import path from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {chromium} from '@playwright/test';
const root=path.resolve('.local/pages-preview'),prefix='/shijimiworks-SchoolFlow/';
const evidence=path.resolve('docs/validation/2026-12-11');
const manifest=JSON.parse(await fs.readFile(path.join(root,'release.json'),'utf8'));
const types={'.html':'text/html; charset=utf-8','.css':'text/css','.png':'image/png','.json':'application/json','.apk':'application/vnd.android.package-archive'};
const server=createServer(async(req,res)=>{
  try{
    const request=new URL(req.url,'http://localhost');if(!request.pathname.startsWith(prefix)){res.writeHead(404).end();return;}
    const relative=decodeURIComponent(request.pathname.slice(prefix.length))||'index.html';
    if(!['index.html','styles.css','icon.png','release.json','SchoolFlow-preview.apk'].includes(relative)){res.writeHead(404).end();return;}
    const bytes=await fs.readFile(path.join(root,relative));res.writeHead(200,{'Content-Type':types[path.extname(relative)],'Content-Length':bytes.length});res.end(bytes);
  }catch{res.writeHead(500).end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const url=`http://127.0.0.1:${server.address().port}${prefix}`;
const browser=await chromium.launch();const errors=[],results=[];
try{
  for(const width of [320,390,768,1280]){
    const page=await browser.newPage({viewport:{width,height:900},acceptDownloads:true});
    page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});page.on('requestfailed',r=>errors.push(r.url()));
    const response=await page.goto(url);assert.equal(response.status(),200);await page.locator('h1').waitFor();
    assert.equal(await page.locator('html').getAttribute('lang'),'ja');
    assert.match(await page.locator('main').innerText(),/合成サンプル専用/);
    assert.match(await page.locator('#install').innerText(),/iPhone用IPAは未提供/);
    assert.equal(await page.locator('a.download').getAttribute('href'),'SchoolFlow-preview.apk');
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`overflow at ${width}`);
    await page.screenshot({path:path.join(evidence,`pages-${width}.png`),fullPage:true});
    if(width===390){
      const pending=page.waitForEvent('download');await page.locator('a.download').click();const download=await pending;
      assert.equal(download.suggestedFilename(),'SchoolFlow-preview.apk');const stream=await download.createReadStream();const hash=createHash('sha256');for await(const chunk of stream)hash.update(chunk);assert.equal(hash.digest('hex'),manifest.sha256);
      await page.locator('a[href="#install"]').click();assert.equal(new URL(page.url()).hash,'#install');
      await page.locator('summary').click();assert(await page.locator('details').getAttribute('open')!==null);
    }
    results.push({width,status:'PASS',horizontalOverflow:false});await page.close();
  }
  for(const file of ['index.html','styles.css','icon.png','release.json']){const response=await fetch(url+file);assert.equal(response.status,200);assert((await response.arrayBuffer()).byteLength>0);}
  assert.deepEqual(errors,[]);await fs.writeFile(path.join(evidence,'30-pages-browser.json'),JSON.stringify({status:'PASS',testedBasePath:prefix,viewports:results,apkDownloadHash:manifest.sha256,errors},null,2)+'\n');
  console.log('PASS: 4 layouts, subpath links, console/network, APK download SHA256, instructions and disclosure.');
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
