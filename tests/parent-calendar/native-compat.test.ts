import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

const sourceRoot=path.resolve('apps/mobile/modules/schoolflow-calendar/android/src/main/java');
async function sources(directory:string):Promise<string[]> {
  const entries=await fs.readdir(directory,{withFileTypes:true});
  return (await Promise.all(entries.map(entry=>entry.isDirectory()?sources(path.join(directory,entry.name)):entry.name.endsWith('.kt')?[path.join(directory,entry.name)]:[]))).flat();
}
test('native calendar keeps Android API24 compatibility without Java API26 desugaring',async()=>{
  const files=await sources(sourceRoot);
  assert.ok(files.length>=2);
  for(const file of files){
    const source=(await fs.readFile(file,'utf8')).replace(/\/\*[\s\S]*?\*\//g,'').replace(/^\s*\/\/.*$/gm,'');
    assert.doesNotMatch(source,/\bjava\.(?:time|nio\.file|util\.Base64)\b/,path.basename(file));
    assert.doesNotMatch(source,/\b(?:ZoneId|ZonedDateTime|LocalDateTime|LocalDate|Instant)\b/,path.basename(file));
  }
});
test('native timezone validation rejects unknown IDs instead of TimeZone GMT fallback',async()=>{
  const folder=path.join(sourceRoot,'jp/shijimiworks/schoolflow/calendar');
  const helper=await fs.readFile(path.join(folder,'CalendarTimeZoneIds.kt'),'utf8');
  const module=await fs.readFile(path.join(folder,'SchoolFlowCalendarModule.kt'),'utf8');
  assert.match(helper,/TimeZone\.getAvailableIDs\(\)/);
  assert.doesNotMatch(helper,/TimeZone\.getTimeZone\(/);
  assert.match(module,/!CalendarTimeZoneIds\.supports\(zone\)/);
  assert.match(module,/CALENDAR_INVALID_TIME_ZONE/);
});
test('AGP9 creates the release host-test task required by the APK workflow',async()=>{
  const build=await fs.readFile(path.resolve('apps/mobile/modules/schoolflow-calendar/android/build.gradle'),'utf8');
  assert.match(build,/testBuildType\s*=\s*['"]release['"]/);
  assert.match(build,/testImplementation\s+['"]junit:junit:4\.13\.2['"]/);
});
