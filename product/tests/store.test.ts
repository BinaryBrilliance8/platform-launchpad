import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { change, create, handle, type Storage } from '../server/domain'
import { sqlite, type D1 } from '../server/sqlite'

// Only the D1 driver interface is emulated. The migration, queries and JSON
// operations run unmodified against a real, isolated SQLite database per test.
const migration = readFileSync(new URL('../drizzle/0000_polls.sql', import.meta.url), 'utf8')
function database(t: TestContext) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(migration)
  const driver: D1 = {
    prepare(sql) {
      const stmt = db.prepare(sql)
      let args: Array<string | number> = []
      function row(r: Record<string, unknown>) {
        assert.equal(typeof r.body, 'string')
        return {body: String(r.body)}
      }
      return {
        bind(...values) { args = values; return this },
        async first() {
          const found = stmt.get(...args)
          return found ? row(found) : null
        },
        async all() { return {results: stmt.all(...args).map(row)} },
        async run() { return {meta: {changes: Number(stmt.run(...args).changes)}} }
      }
    }
  }
  return sqlite(driver)
}

const slot = new Date((Math.ceil(Date.now()/900000)+96)*900000).toISOString()
const fields = {title: "Team's sync 🌐", timezone:'UTC', slots:[slot]}
const vote = {name:'Sam', answers:{[slot]:'maybe'}}
function send(store: Storage, viewer: string, path = '', method = 'GET', payload?: object) {
  return handle(new Request('https://example.test/api/polls' + path, {
    method, headers: {'content-type':'application/json', origin:'https://example.test'},
    body: JSON.stringify(payload)
  }), viewer, store)
}

test('the hosted migration and adapter enforce unique IDs and versioned writes', async t => {
  const store = database(t)
  const p = create(fields,'owner')
  assert.equal(await store.read(p.id),null)
  await store.insert(p)
  await assert.rejects(store.insert(p), /UNIQUE/)
  assert.deepEqual(await store.read(p.id),p)
  const first = change(p,'a','vote',vote)
  const stale = change(p,'b','vote',vote)
  assert.equal(await store.replace(1,first),true)
  assert.equal(await store.replace(1,stale),false)
  assert.deepEqual(await store.read(p.id),first)
})

test('poll history includes only the latest 20 owned or joined polls', async t => {
  const store = database(t)
  const polls = Array.from({length:22}, (_, i) => create(fields,'owner',Date.now()+i*1000))
  for (const p of polls) await store.insert(p)
  const last = polls.at(-1)!
  const joined = change(last,'guest','vote',vote)
  assert.equal(await store.replace(1,joined),true)
  // Assign distinct timestamps independent of the speed of the test machine.
  const recent = {...joined, version:3, updatedAt:new Date(Date.now()+60000).toISOString()}
  assert.equal(await store.replace(2,recent),true)
  assert.deepEqual(await store.list('owner'),[recent,...polls.slice(2,-1).reverse()])
  assert.deepEqual(await store.list('guest'),[recent])
  assert.deepEqual(await store.list("guest' OR 1=1 --"),[])
})

test('invitations grant read access while organizer actions and voter history remain scoped', async t => {
  const store = database(t)
  const response = await send(store,'owner','','POST',fields)
  assert.equal(response.status,201)
  const {poll} = await response.json()
  assert.equal(poll.owner,true)
  const path = '/' + poll.id
  const guest = await (await send(store,'guest',path)).json()
  assert.equal(guest.poll.owner,false)
  assert.ok(!('ownerId' in guest.poll))
  assert.deepEqual((await (await send(store,'guest')).json()).polls,[])
  const final = (who: string, version: number, value: string|null) =>
    send(store,who,path+'/final','PUT',{version,slot:value})
  assert.equal((await final('guest',1,slot)).status,403)
  const voted = await send(store,'guest',path+'/vote','PUT',{...vote,id:'other'})
  assert.equal(voted.status,200)
  assert.equal((await voted.json()).poll.participants[0].id,'guest')
  const index = await (await send(store,'guest')).json()
  assert.equal(index.realtime,'poll')
  assert.equal(index.polls[0].id,poll.id)
  assert.equal((await final('owner',1,slot)).status,409)
  assert.equal((await final('owner',2,slot)).status,200)
  assert.equal((await send(store,'guest',path+'/vote','DELETE')).status,409)
  assert.equal((await final('guest',3,null)).status,403)
  assert.equal((await final('owner',3,null)).status,200)
  assert.equal((await send(store,'guest',path+'/vote','DELETE')).status,200)
  assert.deepEqual(await store.list('guest'),[])
  assert.equal((await store.read(poll.id))?.version,5)
})

// Place a second successful mutation between the outer read and its CAS.
// The competing write always wins, eliminating dependence on timer scheduling.
function interleave(store: Storage, competitor: () => Promise<Response>) {
  let attempts = 0
  const racing: Storage = {
    ...store,
    async replace(version, next) {
      if (++attempts === 1) assert.equal((await competitor()).status,200)
      return store.replace(version,next)
    }
  }
  return {racing, attempts: () => attempts}
}

test('a losing vote retries on fresh state and preserves both voters', async t => {
  const store = database(t)
  const p = create(fields,'owner')
  await store.insert(p)
  const path = '/' + p.id + '/vote'
  const {racing,attempts} = interleave(store, () => send(store,'first',path,'PUT',vote))
  assert.equal((await send(racing,'second',path,'PUT',vote)).status,200)
  assert.equal(attempts(),2)
  const result = await store.read(p.id)
  assert.equal(result?.version,3)
  assert.deepEqual(result?.participants.map(v=>v.id),['first','second'])
})

test('concurrent resubmission of the same vote commits only one revision', async t => {
  const store = database(t)
  const p = create(fields,'owner')
  await store.insert(p)
  const path = '/' + p.id + '/vote'
  const {racing,attempts} = interleave(store, () => send(store,'same',path,'PUT',vote))
  const result = await send(racing,'same',path,'PUT',vote)
  assert.equal(result.status,200)
  assert.equal(attempts(),1)
  assert.equal((await result.json()).poll.version,2)
  assert.equal((await store.read(p.id))?.participants.length,1)
})

test('finalization loses a race to a new vote and must have the organizer review again', async t => {
  const store = database(t)
  const p = create(fields,'owner')
  await store.insert(p)
  const path = '/' + p.id
  const {racing,attempts} = interleave(store, () => send(store,'voter',path+'/vote','PUT',vote))
  const result = await send(racing,'owner',path+'/final','PUT',{version:1,slot})
  assert.equal(result.status,409)
  assert.equal(attempts(),1)
  const saved = await store.read(p.id)
  assert.equal(saved?.version,2)
  assert.equal(saved?.finalSlot,null)
  assert.equal(saved?.participants[0].id,'voter')
})
