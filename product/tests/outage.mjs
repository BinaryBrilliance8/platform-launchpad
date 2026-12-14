import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
const base=process.env.BASE_URL || 'http://127.0.0.1:3099'
const api=base+'/api/polls'
for(let i=0;i<20;i++){
  const {realtime}=await (await fetch(api)).json()
  if(realtime==='poll') break
  await wait(250)
}
assert.equal((await (await fetch(api)).json()).realtime,'poll')
const slot=new Date((Math.ceil(Date.now()/900000)+24)*900000).toISOString()
const request=(method,data)=>({method,headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})
const created=await fetch(api,request('POST',{title:'Outage check',timezone:'UTC',slots:[slot]}))
assert.equal(created.status,201)
const url=api+'/'+(await created.json()).poll.id
const voted=await fetch(url+'/vote',request('PUT',{name:'Tester',answers:{[slot]:'yes'}}))
assert.equal(voted.status,200)
assert.equal((await (await fetch(url)).json()).poll.participants[0].answers[slot],'yes')
console.log('Read and vote with Redis unavailable passed')
