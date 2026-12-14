import {Pool} from 'pg'
import {createClient} from 'redis'
import type {Bus, Storage} from './domain'

export const pool = new Pool({connectionString:process.env.DATABASE_URL,max:12,
  connectionTimeoutMillis:2500, statement_timeout:5000, idleTimeoutMillis:15000})
pool.on('error',()=>console.error(JSON.stringify({event:'idle_pg_error'})))
export const postgres:Storage={
  async read(id){
    const result=await pool.query('SELECT body FROM polls WHERE id=$1',[id])
    return result.rows[0]?.body ?? null
  },
  async list(viewer){
    const result=await pool.query(`SELECT body FROM polls WHERE owner=$1
      OR body->'participants' @> $2::jsonb ORDER BY updated DESC LIMIT 20`,
      [viewer,JSON.stringify([{id:viewer}])])
    return result.rows.map(r=>r.body)
  },
  async insert(p){
    await pool.query('INSERT INTO polls(id,owner,version,updated,body) VALUES($1,$2,$3,$4,$5)',
      [p.id,p.ownerId,p.version,p.updatedAt,p])
  },
  async replace(version,p){
    const result=await pool.query('UPDATE polls SET version=$3,updated=$4,body=$5 WHERE id=$1 AND version=$2',
      [p.id,version,p.version,p.updatedAt,p])
    return result.rowCount===1
  }
}

const channel='overlap:invalidate:v1'
type Listener = (version:number)=>void
const rooms=new Map<string,Set<Listener>>()
let active=0
const publisher=createClient({url:process.env.REDIS_URL,disableOfflineQueue:true,commandsQueueMaxLength:512,
  socket:{connectTimeout:1000,reconnectStrategy:attempt=>Math.min(5000,250*2**Math.min(attempt,5))}})
const subscriber=publisher.duplicate()
let subscribed=false, connecting=false
function connect(){
  if(connecting) return
  connecting=true
  for(const c of [publisher,subscriber]) c.on('error',()=>console.warn('redis_connection_error'))
  void publisher.connect().catch(()=>console.error('redis_publisher_offline'))
  void subscriber.connect().then(()=>subscriber.subscribe(channel,message=>{
    const [id,v]=message.split(':')
    if(Number.isSafeInteger(Number(v))) rooms.get(id)?.forEach(fn=>fn(Number(v)))
  })).then(()=>{subscribed=true}).catch(()=>console.error('redis_subscriber_offline'))
}
export function realtime():Bus|undefined{
  if(!process.env.REDIS_URL) return
  connect()
  if(!subscribed || !subscriber.isReady || !publisher.isReady) return
  return {
    async notify(id,version){
      await Promise.race([publisher.publish(channel,id+':'+version),new Promise((_,reject)=>{
        setTimeout(()=>reject(new Error('redis timeout')),400).unref()
      })])
    },
    async listen(id,request){
      if(active>=1000) return new Response(null,{status:503})
      let cleanup=()=>{}
      const body=new ReadableStream<Uint8Array>({
        start(controller){
          const encoder=new TextEncoder()
          const listeners=rooms.get(id) ?? new Set<Listener>()
          rooms.set(id,listeners)
          let ended=false
          function finish(){
            if(ended) return
            cleanup()
            controller.close()
          }
          function send(data:string){
            if(ended) return
            if((controller.desiredSize??0)<=0) return finish()
            controller.enqueue(encoder.encode(data))
          }
          const listener=(version:number)=>send('event: change\ndata: '+version+'\n\n')
          active++
          listeners.add(listener)
          const pulse=setInterval(()=>subscriber.isReady ? send(': keepalive\n\n'):finish(),15000)
          cleanup=()=>{
            if(ended) return
            ended=true
            active--
            listeners.delete(listener)
            if(!listeners.size) rooms.delete(id)
            clearInterval(pulse)
            request.signal.removeEventListener('abort',finish)
          }
          request.signal.addEventListener('abort',finish,{once:true})
          if(request.signal.aborted) return finish()
          send(': ready\n\n')
        },cancel(){cleanup()}
      },{highWaterMark:16})
      return new Response(body,{headers:{'Content-Type':'text/event-stream',
        'Cache-Control':'no-store, no-transform','X-Accel-Buffering':'no'}})
    }
  }
}
