import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import '../../packages/domain/config.js';

test('Worker scheduler waits for maintenance and reports unavailable DB as retryable HTTP failure', {timeout:30_000}, async () => {
  assert.equal(process.env.SF_MODE, 'local');
  const reservation=createServer();reservation.listen(0,'127.0.0.1');await once(reservation,'listening');
  const address=reservation.address();assert.ok(address && typeof address==='object');
  const port=address.port;await new Promise<void>(resolve=>reservation.close(()=>resolve()));
  const child=spawn(process.execPath,['--import','tsx','services/worker/src/main.ts'],{
    cwd:process.cwd(),windowsHide:true,stdio:'ignore',env:{...process.env,SF_WORKER_PORT:String(port),SF_WORKER_DATABASE_URL:'postgresql://fixture:fixture@127.0.0.1:1/unavailable'}
  });
  let startError=false;child.on('error',()=>{startError=true;});
  try {
    const url=`http://127.0.0.1:${port}`;let ready=false;
    for(let i=0;i<100;i++) {
      assert.equal(startError,false,'worker process starts');
      assert.equal(child.exitCode,null,'worker remains available to report DB failures');
      try {if((await fetch(url+'/health',{signal:AbortSignal.timeout(1000)})).ok){ready=true;break;}} catch {/* startup */}
      await delay(100);
    }
    assert.ok(ready,'isolated worker is listening');
    const headers={authorization:`Bearer ${process.env.SF_WORKER_TOKEN}`};
    const denied=await fetch(url+'/tasks/maintenance',{method:'POST'});assert.equal(denied.status,401);
    const result=await fetch(url+'/tasks/maintenance',{method:'POST',headers,signal:AbortSignal.timeout(10_000)});
    assert.equal(result.status,503,'scheduler must not acknowledge before the failed maintenance completes');
    assert.deepEqual(await result.json(),{error:'MAINTENANCE_FAILED'});
    const local=await fetch(url+'/dispatch',{method:'POST',headers});
    assert.equal(local.status,202,'local immediate dispatch remains asynchronous');
  } finally {
    if(child.exitCode===null){const closed=once(child,'exit');child.kill();await closed;}
  }
});
