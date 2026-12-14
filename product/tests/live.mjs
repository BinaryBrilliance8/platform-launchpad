import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { browser, fixture, root } from './fixtures.mjs';

async function waitForChange(reader, version) {
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const {done, value} = await reader.read();
    if (done) throw new Error('Subscription closed before receiving the vote');
    buffer += decoder.decode(value, { stream: true });
    buffer = buffer.replace(/\r\n/g, '\n');
    assert.ok(buffer.length < 65536, 'SSE frame exceeded 64 KiB');
    let end;
    while ((end = buffer.indexOf('\n\n')) !== -1) {
      const lines = buffer.slice(0, end).split('\n');
      buffer = buffer.slice(end + 2);
      if (!lines.some(s => /^event:\s*change\s*$/.test(s))) continue;
      const payload = lines.filter(s => s.startsWith('data:')).map(s => s.slice(5).trim()).join('\n');
      const message = JSON.parse(payload);
      const next = Number(message?.version ?? message);
      if (next < version) continue;
      assert.equal(next, version, 'Wrong revision in Redis notification');
      return next;
    }
  }
}

const owner = browser(), attendee = browser(), observer = browser();
const poll = fixture('Integration check');
const made = await owner.request('', 'POST', poll, [201]);
assert.ok(made.setCookie, 'Creating a poll must establish a session');
assert.equal(made.data.poll.owner, true);
assert.equal(made.data.poll.version, 1);
assert.deepEqual(made.data.poll.slots, poll.slots);
assert.ok(!('ownerId' in made.data.poll));
const id = made.data.poll.id;
const url = '/' + id;
let ownerIndex = (await owner.request()).data;
// On a cold start the service advertises polling until Redis SUBSCRIBE is ready.
const readyBy=performance.now()+10000;
while (ownerIndex.realtime!=='sse' && performance.now()<readyBy){
  await sleep(120);
  ownerIndex=(await owner.request()).data;
}
assert.equal(ownerIndex.viewerId, made.data.viewerId);
assert.equal(ownerIndex.polls.find(p => p.id === id)?.owner, true);
assert.equal(ownerIndex.realtime, 'sse', 'Run this test against the Postgres + Redis stack');
const before = (await attendee.request(url)).data;
assert.notEqual(before.viewerId, ownerIndex.viewerId);
assert.equal(before.poll.owner, false);
assert.ok(!('ownerId' in before.poll));
assert.ok(!(await attendee.request()).data.polls.some(p => p.id === id));
await attendee.request(url+'/final', 'PUT', {slot:poll.slots[0],version:1}, [403]);
await attendee.request(url+'/vote', 'PUT', {name:'Test',answers:{unknown:'yes'}}, [400]);
const vote = {name:'Attendee',answers:{
  [poll.slots[0]]:'yes',[poll.slots[1]]:'maybe',[poll.slots[2]]:'no',
}};

const stop = new AbortController();
const alarm = setTimeout(() => stop.abort(new Error('SSE change deadline exceeded')), 15000);
let reader;
const opened = performance.now();
let seenAfterMs;
try {
  const stream = await fetch(new URL('/api/polls' + url + '/events', root), {
    signal:stop.signal, redirect:'error', headers:{...owner.headers(),accept:'text/event-stream'},
  });
  assert.equal(stream.status,200);
  assert.match(stream.headers.get('content-type') || '',/^text\/event-stream/);
  reader = stream.body.getReader();
  const sentAt = performance.now();
  const [write, received] = await Promise.all([
    attendee.request(url+'/vote', 'PUT', vote),
    waitForChange(reader,2).then(revision=>({revision,ms:performance.now()-sentAt})),
  ]);
  assert.equal(write.data.poll.version,received.revision);
  seenAfterMs=received.ms;
} finally {
  clearTimeout(alarm);
  stop.abort();
  await reader?.cancel().catch(()=>{});
}
const changed = (await owner.request(url)).data.poll;
assert.equal(changed.version,2);
assert.deepEqual(changed.participants,[{id:before.viewerId,...vote}]);
assert.equal((await attendee.request(url+'/vote','PUT',vote)).data.poll.version,2);
assert.equal((await attendee.request()).data.polls.find(p=>p.id===id)?.owner,false);
assert.equal((await observer.request()).data.polls.length,0);
await owner.request(url+'/final','PUT',{slot:poll.slots[0],version:1},[409]);
assert.equal((await owner.request(url+'/final','PUT',{slot:poll.slots[0],version:2})).data.poll.version,3);
assert.equal((await observer.request(url)).data.poll.finalSlot,poll.slots[0]);
await attendee.request(url+'/vote','PUT',vote,[409]);
await attendee.request(url+'/vote','DELETE',undefined,[409]);
const reopened = (await owner.request(url+'/final','PUT',{slot:null,version:3})).data.poll;
assert.equal(reopened.version,4);
assert.equal(reopened.finalSlot,null);
assert.equal(reopened.participants.length,1);
const removed = (await attendee.request(url+'/vote','DELETE')).data.poll;
assert.equal(removed.version,5);
assert.deepEqual(removed.participants,[]);
assert.equal((await attendee.request(url+'/vote','DELETE')).data.poll.version,5);
assert.ok(!(await attendee.request()).data.polls.some(p=>p.id===id));
assert.equal((await owner.request(url)).data.poll.version,5);
console.log(JSON.stringify({status:'passed',sessions:3,finalVersion:5,
  checked:['cookie identity','owner checks','validation','Redis SSE across clients',
    'idempotent updates','list isolation','stale finalization','closed poll','reopen','vote removal'],
  notificationMs:seenAfterMs,elapsedSinceSubscriptionMs:performance.now()-opened},null,2));
