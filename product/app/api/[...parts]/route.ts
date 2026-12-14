import {handle,identify} from '../../../server/domain'
import {postgres,pool,realtime} from '../../../server/node'

export const runtime='nodejs'
export const dynamic='force-dynamic'

async function serve(req: Request){
  const url=new URL(req.url)
  try {
    const bus=realtime()
    if(url.pathname==='/api/health') {
      await pool.query('SELECT 1 FROM polls LIMIT 1')
      return Response.json({ok:true,realtime:bus?'sse':'poll'},{headers:{'Cache-Control':'no-store'}})
    }
    const previous=/(?:^|;\s*)overlap=([a-f0-9-]{36})(?:;|$)/.exec(req.headers.get('cookie')??'')?.[1]
    const secret=previous??crypto.randomUUID()
    const response=await handle(req,await identify(secret),postgres,bus)
    if(!previous) response.headers.set('Set-Cookie','overlap='+secret+'; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax'+
      (url.protocol==='https:' || process.env.SECURE_COOKIE==='1'?'; Secure':''))
    return response
  } catch(error){
    const trace=crypto.randomUUID()
    console.error(JSON.stringify({event:'request_failed',trace,type:error instanceof Error ? error.name : 'unknown'}))
    return Response.json({error:'Service unavailable. Please try again.',trace},{status:503})
  }
}
export {serve as GET,serve as PUT,serve as POST,serve as DELETE}
