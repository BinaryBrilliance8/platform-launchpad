import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import handler from '../dist/server/index.js'
const db=new DatabaseSync(':memory:')
db.exec(readFileSync('drizzle/0000_polls.sql','utf8'))
const DB={prepare(sql){
  const stmt=db.prepare(sql)
  return {bind(...params){
    return {first:()=>stmt.get(...params),all:()=>({results:stmt.all(...params)}),run:()=>({meta:stmt.run(...params)})}
  }}
}}
async function hit(path,id,method='GET',body){
  const headers={'content-type':'application/json'}
  if(id) headers['oai-authenticated-user-id']=id
  return handler.fetch(new Request('https://scheduler.test'+path,{method,headers,body:JSON.stringify(body)}),{DB})
}
for(const path of ['/','/app.css','/app.js','/gateway','/workflow']){
  const r=await hit(path)
  assert.equal(r.status,200)
  const body=await r.text()
  if(['/gateway','/workflow'].includes(path)){
    const text=body.match(/<script type="application\/json" id="data">(.+?)<\/script>/s)[1]
    assert.ok(JSON.parse(text).report,'Missing evidence '+path)
  }
}
assert.equal((await hit('/api/polls')).status,401)
const slot=new Date(Math.ceil(Date.now()/900000)*900000+900000).toISOString()
const r=await hit('/api/polls','alice','POST',{title:'Review',timezone:'UTC',slots:[slot]})
assert.equal(r.status,201)
const url='/api/polls/'+(await r.json()).poll.id
assert.equal((await hit(url+'/vote','bob','PUT',{name:'B',answers:{[slot]:'yes'}})).status,200)
assert.equal((await hit(url+'/final','bob','PUT',{slot,version:2})).status,403)
assert.equal((await hit(url+'/final','alice','PUT',{slot,version:2})).status,200)
assert.equal((await (await hit('/api/polls','bob')).json()).polls[0].finalSlot,slot)
db.close()
console.log('Worker assets, both benchmark views, identity boundary, voting and finalization passed.')
