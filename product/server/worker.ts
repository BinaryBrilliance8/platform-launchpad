import {handle,identify} from './domain'
import {sqlite,type D1} from './sqlite'

declare const FILES: Record<string,[string,string]>

export default {
  async fetch(req:Request,env:{DB:D1}) {
    const path=new URL(req.url).pathname
    try {
      if(path.startsWith('/api/')){
        // The Sites ingress supplies this value. Never run this adapter behind
        // a proxy that forwards arbitrary identity headers from untrusted clients.
        const user=req.headers.get('oai-authenticated-user-id')
        if(!user) return Response.json({error:'Please sign in.'},{status:401})
        return await handle(req,await identify(user),sqlite(env.DB))
      }
      if(!Object.hasOwn(FILES,path)) return new Response('Page not found',{status:404})
      const [mime,body]=FILES[path]
      return new Response(req.method==='HEAD'?null:body,{headers:{
        'Content-Type':mime+'; charset=utf-8','Referrer-Policy':'no-referrer',
        'X-Content-Type-Options':'nosniff','Cache-Control':'private, no-cache'
      }})
    } catch(e){
      const trace=crypto.randomUUID()
      console.error(JSON.stringify({event:'worker_request_error',trace,type:e instanceof Error?e.name:'unknown'}))
      return Response.json({trace,error:'Service unavailable. Please retry.'},{status:503})
    }
  }
}
