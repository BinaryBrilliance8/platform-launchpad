import assert from 'node:assert/strict';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { randomInt, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { browser, fixture } from './fixtures.mjs';

const voterCount = 8;
const updates = 50;
const retries = 6;
const folder = new URL('../results/',import.meta.url);
const report = new URL('benchmark.json',folder);
const tmp = new URL('benchmark.'+process.pid+'.tmp',folder);
const rows = [];
const meta = {
  environment:process.env.BENCH_ENV || 'Unspecified local environment',
  node:process.version,os:process.platform,arch:process.arch,
  workload:{
    voters:voterCount,updatesPerVoter:updates,polls:1,slots:3,expectedUpdates:voterCount*updates,
    operation:'PUT vote, alternating three answers per actor, one outstanding request per actor',
    retryPolicy:'At most six client retries for HTTP 409 with exponential random jitter',
    timing:'One closed-loop run. Timed updates after all sessions open. Per-update latency through JSON acknowledgment includes client retries and wait. Final read and verification excluded.',
    scope:'HTTP API writes with Redis notifications. No active SSE subscribers or browser rendering.',
  },
  sourceSha256:{},
};
for (const file of ['server/domain.ts','server/node.ts','app/api/[...parts]/route.ts','schema.sql','package-lock.json','tests/fixtures.mjs','tests/load.mjs']) {
  meta.sourceSha256[file]=createHash('sha256').update(await readFile(new URL('../'+file,import.meta.url))).digest('hex');
}

async function publish(fields){
  await writeFile(tmp, JSON.stringify({...meta,...fields},null,2)+'\n');
  await rename(tmp,report);
}
function percentile(values,percent){
  return values[Math.ceil(values.length*percent/100)-1];
}

await mkdir(folder,{recursive:true});
await publish({status:'running'});
try{
  const owner = browser();
  const created=(await owner.request('', 'POST', fixture('Concurrent update trial'),[201])).data.poll;
  const poll='/'+created.id;
  const voters=await Promise.all(Array.from({length:voterCount},async(_,i)=>{
    const client=browser();
    const view=(await client.request(poll)).data;
    assert.equal(view.poll.owner,false);
    return {client,id:view.viewerId,index:i,name:'Load actor '+(i+1)};
  }));
  assert.equal(new Set(voters.map(a=>a.id)).size,voterCount);
  function answers(actor,iteration){
    const choices = ['yes','maybe','no'];
    return Object.fromEntries(created.slots.map((slot,i)=>[slot,choices[(actor+iteration+i)%3]]));
  }
  const seenVersions=new Set();
  const started=performance.now();
  const outcomes=await Promise.allSettled(voters.map(async voter=>{
    for(let j=0;j<updates;j++){
      const body={name:voter.name,answers:answers(voter.index,j)};
      const start=performance.now();
      let rejected=0;
      let ack;
      for(;;){
        const result=await voter.client.request(poll+'/vote','PUT',body,[200,409]);
        if(result.status===200){ack=result.data;break;}
        rejected++;
        if(rejected>retries)throw new Error('Client retry budget exceeded');
        await sleep(randomInt(1,Math.min(250,5*(2**rejected))));
      }
      const latency=performance.now()-start;
      assert.equal(ack.viewerId,voter.id);
      const receipt=ack.poll.participants.find(p=>p.id===voter.id);
      assert.deepEqual(receipt?.answers,body.answers);
      assert.ok(!seenVersions.has(ack.poll.version),'Duplicate acknowledged revision');
      seenVersions.add(ack.poll.version);
      rows.push({actor:voter.index,iteration:j,version:ack.poll.version,retries409:rejected,latencyMs:latency});
    }
  }));
  const elapsedMs=performance.now()-started;
  const failed=outcomes.find(result=>result.status==='rejected');
  if(failed)throw failed.reason;
  const retained=(await owner.request(poll)).data.poll;
  assert.equal(retained.version,created.version+voterCount*updates);
  assert.equal(rows.length,voterCount*updates);
  for(let v=created.version+1;v<=retained.version;v++)assert.ok(seenVersions.has(v),'Unacknowledged change');
  assert.equal(retained.participants.length,voterCount);
  for(const voter of voters){
    assert.deepEqual(retained.participants.find(p=>p.id===voter.id),
      {id:voter.id,name:voter.name,answers:answers(voter.index,updates-1)});
  }
  const times=rows.map(r=>r.latencyMs).sort((a,b)=>a-b);
  const conflicts=rows.reduce((n,s)=>n+s.retries409,0);
  const summary={
    status:'passed',elapsedMs,successfulUpdates:rows.length,conflicts409:conflicts,
    httpAttempts:rows.length+conflicts,retainedVoters:retained.participants.length,
    finalVersion:retained.version,allLatestAnswersVerified:true,
    successfulUpdatesPerSecond:rows.length*1000/elapsedMs,
    attemptsPerSecond:(rows.length+conflicts)*1000/elapsedMs,
    latencyMs:{p50:percentile(times,50),p95:percentile(times,95),p99:percentile(times,99),max:times.at(-1)},
  };
  await publish({...summary,samples:rows});
  console.log(JSON.stringify(summary,null,2));
} catch(error) {
  await publish({status:'failed',completedUpdates:rows.length,samples:rows,reason:error.message});
  throw error;
}
