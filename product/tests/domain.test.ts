import assert from 'node:assert/strict'
import { test } from 'node:test'
import { change, create, handle, identify, InputError, view, type Storage } from '../server/domain'

const quarter = 15 * 60 * 1000
const base = Date.parse('2030-01-01T00:00:00.000Z')
const time = (ms: number) => new Date(ms).toISOString()
const first = time(base + quarter)
const second = time(base + 2 * quarter)
const fields = {title: '  Team standup  ', timezone: 'UTC', slots: [second, first]}
const poll = () => create(fields, 'organizer', base)
const answer = {name: ' Ada ', answers: {[first]: 'yes', [second]: 'maybe'}}
const status = (code: number) => (err: unknown) => err instanceof InputError && err.status === code

test('creation normalizes titles, sorts a copy and accepts the inclusive upper time bound', () => {
  const data = structuredClone(fields)
  const p = create(data, 'organizer', base)
  assert.deepEqual(p.slots, [first, second])
  assert.deepEqual(data.slots, [second, first])
  assert.equal(p.updatedAt, time(base))
  assert.equal(p.title, 'Team standup')
  assert.equal(p.version, 1)
  assert.equal(p.finalSlot, null)
  assert.deepEqual(p.participants, [])
  const last = time(base + 365 * 86400000)
  assert.deepEqual(create({...data, slots: [last]}, 'o', base).slots, [last])
  const slots = Array.from({length: 48}, (_, i) => time(base + (i+1) * quarter))
  assert.equal(create({...data, slots}, 'o', base).slots.length, 48)
})

test('creation rejects duplicate, ambiguous, noncanonical and out-of-range timestamps', () => {
  const invalid = [null, [], first, [false], [first, first], [time(base)], [time(base-quarter)],
    [time(base+quarter+1)], [time(base+365*86400000+quarter)], ['invalid'],
    ['2030-01-01T00:15:00Z'], ['2030-01-01T01:15:00.000+01:00'], ['2030-02-31T00:15:00.000Z'],
    Array.from({length:49}, (_,i) => time(base+(i+1)*quarter))]
  for (const slots of invalid) {
    assert.throws(() => create({...fields, slots}, 'o', base), status(400))
  }
})

test('text validation rejects control characters, malformed Unicode, invalid zones and excessive lengths', () => {
  for (const title of [false, '', ' ', 'a'.repeat(81), 'line\nbreak', 'a\u007f', '\ud800', '\udfff']) {
    assert.throws(() => create({...fields, title}, 'o', base), status(400))
  }
  assert.equal(create({...fields,title:'🌍'}, 'o', base).title, '🌍')
  for (const timezone of [null,'', 'Unknown/Atlantis']) {
    assert.throws(() => create({...fields, timezone}, 'o', base), status(400))
  }
})

test('session identities are stable and public poll views do not expose the owner field', async () => {
  const id = await identify('first session')
  assert.match(id, /^[0-9a-f]{32}$/)
  assert.equal(await identify('first session'), id)
  assert.notEqual(await identify('second session'), id)
  const p = create(fields, id, base)
  assert.equal(view(p, id).owner, true)
  const publicPoll = view(p, 'other')
  assert.equal(publicPoll.owner, false)
  assert.ok(!('ownerId' in publicPoll))
})

test('votes belong to the authenticated viewer and one viewer cannot remove another vote', () => {
  const original = poll()
  const p = change(original, 'one', 'vote', {...answer, id:'two', ownerId:'one'})
  assert.equal(original.participants.length, 0)
  assert.equal(p.ownerId, original.ownerId)
  assert.deepEqual(p.participants, [{id:'one', name:'Ada', answers:answer.answers}])
  assert.equal(change(p, 'two', 'remove', {id:'one'}), p)
  const updated = change(p, 'two', 'vote', answer)
  const reduced = change(updated, 'two', 'remove', {id:'one'})
  assert.deepEqual(reduced.participants,p.participants)
  assert.equal(change(reduced, 'two', 'remove', {}), reduced)
})

test('reordered vote keys and reordered persisted JSON fields do not advance the revision', () => {
  const p = change(poll(), 'one', 'vote', answer)
  const replay = {name:'Ada',answers:{[second]:'maybe',[first]:'yes'}}
  assert.equal(change(p, 'one', 'vote', replay), p)
  const [{id, name, answers}] = p.participants
  const loaded = {...p, participants:[{answers,name,id}]}
  assert.equal(change(loaded, 'one', 'vote', answer), loaded)
  const fewer = change(p, 'one', 'vote', {name, answers:{[first]:'yes'}})
  assert.equal(fewer.version, p.version+1)
  assert.deepEqual(fewer.participants[0].answers, {[first]:'yes'})
  assert.equal(p.participants[0].answers[second], 'maybe')
})

test('a poll accepts only nonempty, known slot-to-choice maps and valid names', () => {
  const p = poll()
  for (const answers of [null, [], {}, 'yes', {wrong:'yes'}, {[first]: 1}, {[first]:'YES'},
    {[first]:'yes',[second]:false}, {[first]:['yes']}]) {
    assert.throws(() => change(p, 'one', 'vote', {...answer,answers}), status(400))
  }
  for (const name of ['', 9, 'a'.repeat(41), 'invalid\u0000']) {
    assert.throws(() => change(p, 'one', 'vote', {...answer,name}), status(400))
  }
})

test('the participant limit blocks new voters while allowing replacements and removals', () => {
  let p = poll()
  for (let i=0; i<100; i++) p=change(p, String(i), 'vote', answer)
  assert.throws(() => change(p, 'extra', 'vote', answer), status(409))
  const edited = change(p, '99', 'vote', {...answer, name:'Edited'})
  assert.equal(edited.participants.length,100)
  assert.equal(edited.participants[99].name,'Edited')
  assert.equal(change(change(edited,'99','remove',{}),'extra','vote',answer).participants.length,100)
})

test('only the organizer can close or reopen and both actions require the visible revision', () => {
  const slot = time((Math.floor(Date.now()/quarter)+12)*quarter)
  const p = create({...fields, slots:[slot]},'owner')
  const final = {version:1,slot}
  assert.throws(() => change(p,'other','final',final),status(403))
  assert.throws(() => change(p,'owner','final',{...final,version:'1'}),status(409))
  assert.throws(() => change(p,'owner','final',{...final,slot:time(Date.parse(slot)+quarter)}),status(400))
  const closed = change(p,'owner','final',final)
  assert.equal(closed.finalSlot,slot)
  assert.throws(() => change(closed,'guest','vote',{}),status(409))
  assert.throws(() => change(closed,'owner','remove',{}),status(409))
  assert.throws(() => change(closed,'guest','final',{version:2,slot:null}),status(403))
  assert.throws(() => change(closed,'owner','final',{version:1,slot:null}),status(409))
  assert.equal(change(closed,'owner','final',{version:2,slot:null}).finalSlot,null)
})

test('a slot that passed since creation cannot be finalized', () => {
  const past = time(quarter)
  const p = create({...fields,slots:[past]},'owner',0)
  assert.throws(() => change(p,'owner','final',{slot:past,version:1}),status(400))
})

const forbidden = async (): Promise<never> => assert.fail('Unexpected storage access')
const noStorage: Storage = {read:forbidden,list:forbidden,insert:forbidden,replace:forbidden}
function send(body: BodyInit | null, headers: Record<string,string> = {}) {
  return handle(new Request('https://example.test/api/polls', {
    method:'POST', headers:{'content-type':'application/json',...headers},body
  }), 'one', noStorage)
}

test('the HTTP boundary rejects non-object JSON, invalid UTF-8, wrong types and missing bodies', async () => {
  for (const body of [null, '', '{','null','1','true','[]','"value"',new Uint8Array([0xc3,0x28])]) {
    const response = await send(body)
    assert.equal(response.status,400)
    assert.equal(response.headers.get('cache-control'),'no-store')
    assert.ok((await response.json()).error)
  }
  assert.equal((await send('{}',{'content-type':'text/plain'})).status,415)
})

test('size enforcement counts bytes across chunks, accepts the exact boundary and cancels overflow', async () => {
  const exact = '"'+ 'é'.repeat(8191)+'"'
  assert.equal(Buffer.byteLength(exact),16384)
  // A scalar is rejected by shape validation only after passing the byte limit.
  assert.equal((await send(exact)).status,400)
  assert.equal((await send(exact+' ')).status,413)
  let cancelled=false
  const body = new ReadableStream({
    start(c){c.enqueue(new Uint8Array(8192)); c.enqueue(new Uint8Array(8193))},
    cancel(){cancelled=true}
  })
  const init = {method:'POST',body,duplex:'half',headers:{'content-type':'application/json'}}
  const req = new Request('https://example.test/api/polls', init)
  assert.equal((await handle(req,'one',noStorage)).status,413)
  assert.equal(cancelled,true)
})

test('foreign-origin changes and unsupported methods are rejected before touching storage',async () => {
  for (const headers of [{origin:'https://other.test'}, {origin:'null'},
    {origin:'https://example.test','sec-fetch-site':'cross-site'}] as Record<string,string>[]) {
    assert.equal((await send('{}',headers)).status,403)
  }
  const request = new Request('https://example.test/api/polls',{method:'PATCH'})
  assert.equal((await handle(request,'one',noStorage)).status,405)
  assert.equal((await handle(new Request('https://example.test/api/polls/bad'),'one',noStorage)).status,404)
})
