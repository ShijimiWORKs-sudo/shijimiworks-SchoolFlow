import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {stripVTControlCharacters} from 'node:util';
const evidence='docs/validation/2026-12-11';
const [runId,buildRunId,p0RunId]=process.argv.slice(2);
assert.match(runId??'',/^\d+$/);
assert.match(buildRunId??'',/^\d+$/);assert.match(p0RunId??'',/^\d+$/);
const gh=args=>execFileSync('gh',args,{encoding:'utf8',windowsHide:true,maxBuffer:20_000_000});
const native=JSON.parse(gh(['run','view',runId,'--json','headSha,conclusion,jobs,url']));
const p0=JSON.parse(gh(['run','view',p0RunId,'--json','headSha,conclusion,url']));
assert.equal(native.conclusion,'success');assert.equal(p0.conclusion,'success');
const report=JSON.parse(fs.readFileSync(`${evidence}/23-android-build.json`,'utf8'));
assert.equal(report.status,'PASS');assert.equal(p0.headSha,report.source_commit);
const apkSha=createHash('sha256').update(fs.readFileSync('.local/pages-preview/SchoolFlow-preview.apk')).digest('hex');
assert.equal(apkSha,report.apk_sha256);
const suites=[];
for(const api of [30,36]){
  const input=`.local/mobile-ui/final-api${api}`,output=`${evidence}/native-api${api}`;
  const provenance=JSON.parse(fs.readFileSync(`${input}/provenance.json`,'utf8'));
  assert.equal(provenance.apk_source_commit,report.source_commit);
  assert.equal(provenance.build_run,Number(buildRunId));
  assert.equal(provenance.test_commit,native.headSha);
  assert.equal(provenance.application_source_unchanged,true);
  const verified=JSON.parse(fs.readFileSync(`${input}/android-build.json`,'utf8'));
  assert.equal(verified.status,'PASS');assert.equal(verified.apk_sha256,apkSha);
  assert.equal(fs.readFileSync(`${input}/android-api.txt`,'utf8').trim(),String(api));
  fs.mkdirSync(output,{recursive:true});
  for(const name of ['results.xml','large-text-results.xml','extended-results.xml']){
    const xml=fs.readFileSync(`${input}/${name}`,'utf8');
    assert.match(xml,/tests="1" failures="0"/);assert.match(xml,/status="SUCCESS"/);assert(!/<failure|<error/.test(xml));
    fs.copyFileSync(`${input}/${name}`,`${output}/${name}`);
    suites.push({api,suite:name,status:'PASS',seconds:Number(xml.match(/time="([\d.]+)"/)[1])});
  }
  const logcat=fs.readFileSync(`${input}/native-logcat.txt`,'utf8');
  assert(!/FATAL EXCEPTION|\bE[/\s]+(ReactNativeJS|AndroidRuntime)\b/.test(logcat),'Native crash/error in logcat');
  for(const file of ['provenance.json','android-build.json','android-api.txt','device-model.txt','cpu-abi.txt','native-logcat.txt'])fs.copyFileSync(`${input}/${file}`,`${output}/${file}`);
  for(const mode of ['normal','large-text','extended']){
    const files=fs.readdirSync(`${input}/${mode}`,{recursive:true}).map(file=>path.join(input,mode,file));
    const deviceLog=files.find(file=>path.basename(file)==='device-logcat.txt');assert(deviceLog,'Missing per-flow device log');
    const nativeLog=fs.readFileSync(deviceLog,'utf8').split(/\r?\n/).filter(line=>/ReactNativeJS|AndroidRuntime|FATAL EXCEPTION/.test(line)).join('\n')+'\n';
    assert(!/FATAL EXCEPTION|\bE[/\s]+(ReactNativeJS|AndroidRuntime)\b/.test(nativeLog),`Crash/error in API${api} ${mode}`);
    fs.mkdirSync(`${output}/${mode}`,{recursive:true});fs.writeFileSync(`${output}/${mode}/native-logcat.txt`,nativeLog);
    for(const file of files.filter(file=>['commands.json','manifest.json'].includes(path.basename(file))||file.includes(`${path.sep}takeScreenshot${path.sep}`)&&file.endsWith('.png'))){
      const target=path.join(output,mode,path.basename(file));fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(file,target);
    }
  }
  const job=native.jobs.find(job=>[`android (${api})`,`android-test (${api})`].includes(job.name));assert.equal(job.conclusion,'success');
  const log=gh(['api','--allow-escape-sequences',`repos/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions/jobs/${job.databaseId}/logs`]);
  fs.writeFileSync(`${output}/ci.txt`,stripVTControlCharacters(log).split(/\r?\n/).map(line=>line.trimEnd()).join('\n').trimEnd()+'\n');
}
assert.equal(JSON.parse(fs.readFileSync(`${evidence}/30-pages-browser.json`,'utf8')).apkDownloadHash,apkSha);
const gate={status:'PASS',checked_at:new Date().toISOString(),source_commit:report.source_commit,apk_sha256:apkSha,build_run:Number(buildRunId),build_job_conclusion:'success',native_test_commit:native.headSha,native_workflow_run:Number(runId),native_workflow_conclusion:native.conclusion,native_workflow_url:native.url,p0_workflow_run:Number(p0RunId),p0_workflow_conclusion:p0.conclusion,suites,physical_device_tested:false,ios_native_tested:false,known_warnings:['Expo Doctor React duplicate warning (19/20 checks)','npm audit: 3 moderate, 0 high, 0 critical']};
fs.writeFileSync(`${evidence}/release-gate.json`,JSON.stringify(gate,null,2)+'\n');
console.log(JSON.stringify(gate,null,2));
