// Audit the 400 raw samples and archived source hashes without sending new votes.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const input=process.argv[2] || new URL('../results/benchmark.json',import.meta.url);
const report=JSON.parse(await readFile(input,'utf8'));
assert.equal(report.status,'passed');
assert.equal(report.allLatestAnswersVerified,true);
assert.equal(report.workload.voters,8);
assert.equal(report.workload.updatesPerVoter,50);
assert.equal(report.workload.polls,1);
assert.equal(report.samples.length,400);
assert.equal(report.retainedVoters,8);
assert.equal(report.finalVersion,401);
assert.ok(report.elapsedMs>0 && Number.isFinite(report.elapsedMs));
for (const file of ['server/domain.ts','server/node.ts','app/api/[...parts]/route.ts','schema.sql','package-lock.json','tests/fixtures.mjs','tests/load.mjs']) {
  const source=await readFile(new URL('../'+file,import.meta.url));
  assert.equal(createHash('sha256').update(source).digest('hex'),report.sourceSha256[file],file);
}

const ordered=[...report.samples].sort((a,b)=>a.version-b.version);
const iterations=Array(8).fill(0);
let conflicts=0;
for(const [index,row] of ordered.entries()){
  assert.equal(row.version,index+2);
  assert.ok(Number.isInteger(row.actor)&&row.actor>=0&&row.actor<8);
  assert.equal(row.iteration,iterations[row.actor]++);
  assert.ok(Number.isInteger(row.retries409)&&row.retries409>=0&&row.retries409<=6);
  assert.ok(Number.isFinite(row.latencyMs)&&row.latencyMs>0&&row.latencyMs<=report.elapsedMs);
  conflicts+=row.retries409;
}
assert.deepEqual(iterations,Array(8).fill(50));
assert.equal(report.conflicts409,conflicts);
assert.equal(report.httpAttempts,400+conflicts);
assert.equal(report.successfulUpdates,400);
assert.equal(report.successfulUpdatesPerSecond,400000/report.elapsedMs);
assert.equal(report.attemptsPerSecond,(400+conflicts)*1000/report.elapsedMs);
const values=ordered.map(row=>row.latencyMs).sort((a,b)=>a-b);
for(const p of [50,95,99])assert.equal(values[p*4-1],report.latencyMs['p'+p]);
assert.equal(values.at(-1),report.latencyMs.max);
console.log('Checked 400 vote timings, per-actor ordering, contiguous revisions, throughput and source hashes.');
