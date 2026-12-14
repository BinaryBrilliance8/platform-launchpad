export type Choice = 'yes' | 'no' | 'maybe'
export type Participant = {id: string; name: string; answers: Record<string, Choice>}
export type Poll = {
  id: string; ownerId: string; title: string; timezone: string; slots: string[];
  version: number; finalSlot: string | null; updatedAt: string; participants: Participant[]
}
export type Storage = {
  read(id: string): Promise<Poll | null>
  list(viewer: string): Promise<Poll[]>
  insert(poll: Poll): Promise<void>
  replace(oldVersion: number, poll: Poll): Promise<boolean>
}
export type Bus = {
  notify(id: string, version: number): Promise<void>
  listen(id: string, request: Request): Promise<Response>
}
export class InputError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}
function requireValue(state: unknown, reason: string, code = 400): asserts state {
  if (!state) throw new InputError(code, reason)
}
type Payload = Record<string,unknown>
function object(raw: unknown): asserts raw is Payload {
  requireValue(raw && typeof raw === 'object' && !Array.isArray(raw), 'Expected a JSON object.')
}
function text(value: unknown, limit: number, field: string) {
  requireValue(typeof value === 'string' && value.trim().length && value.length <= limit
    && !/[\u0000-\u001f\u007f\ud800-\udfff]/u.test(value), 'Enter a valid ' + field + ' up to ' + limit + ' characters.')
  return value.trim()
}
export function create(data: Payload, ownerId: string, now = Date.now()): Poll {
  const title = text(data.title, 80, 'title')
  const timezone = text(data.timezone, 80, 'time zone')
  try { new Intl.DateTimeFormat('en', {timeZone: timezone}) }
  catch { throw new InputError(400, 'Choose a recognized time zone.') }
  const slots = data.slots
  requireValue(Array.isArray(slots) && slots.length && slots.length <= 48 &&
    new Set(slots).size === slots.length, 'Choose 1–48 distinct time slots.')
  for (const value of slots) {
    const ms = typeof value === 'string' ? Date.parse(value) : NaN
    requireValue(ms > now && ms <= now + 365 * 86400000 && ms % 900000 === 0 &&
      new Date(ms).toISOString() === value, 'Choose a future time in the next year on a 15-minute boundary.')
  }
  return {id: crypto.randomUUID(), title, timezone, ownerId, slots: slots.slice().sort(),
    finalSlot: null, participants: [], version: 1, updatedAt: new Date(now).toISOString()}
}
export function view(poll: Poll, viewer: string) {
  const {ownerId, ...publicData} = poll
  return {...publicData, owner: ownerId === viewer}
}
export function change(poll: Poll, viewer: string, action: 'vote'|'remove'|'final', data: Payload): Poll {
  const next = {...poll, version: poll.version + 1, updatedAt: new Date().toISOString()}
  if (action === 'final') {
    requireValue(poll.ownerId === viewer, 'Only the organizer can do that.', 403)
    requireValue(data.version === poll.version, 'The poll changed. Review the latest votes and try again.', 409)
    const s = data.slot
    requireValue(s === null || (typeof s === 'string' && poll.slots.includes(s) && Date.parse(s)>Date.now()),
      'Choose a future slot from this poll.')
    next.finalSlot = s
    return next
  }
  requireValue(!poll.finalSlot, 'Voting has closed. Ask the organizer to reopen this poll.', 409)
  const index = poll.participants.findIndex(p => p.id === viewer)
  if (action === 'remove') {
    if (index === -1) return poll
    next.participants = poll.participants.filter(p => p.id !== viewer)
  } else {
    const name = text(data.name, 40, 'name')
    const answers = data.answers
    object(answers)
    requireValue(Object.keys(answers).length > 0, 'Mark at least one time.')
    const checked: Record<string, Choice> = {}
    for (const [slot, value] of Object.entries(answers)) {
      requireValue(poll.slots.includes(slot) && (value === 'yes' || value === 'maybe' || value === 'no'),
        'Invalid time or vote.')
      checked[slot] = value
    }
    requireValue(index > -1 || poll.participants.length < 100, 'This poll already has 100 participants.', 409)
    const participant = {id: viewer, name, answers: checked}
    // JSONB does not preserve object key ordering. Compare logical vote content.
    const prior=poll.participants[index]
    if (prior && prior.name===name && Object.keys(prior.answers).length===Object.keys(checked).length &&
        Object.entries(checked).every(([k,v])=>prior.answers[k]===v)) return poll
    next.participants = poll.participants.slice()
    next.participants[index < 0 ? next.participants.length : index] = participant
  }
  return next
}

async function readJSON(req: Request) {
  requireValue(req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json',
    'Use JSON.', 415)
  const reader = req.body?.getReader()
  requireValue(reader, 'Missing body.')
  let size = 0
  const chunks: Uint8Array[] = []
  while (true) {
    const r = await reader.read()
    if (r.done) break
    size += r.value.byteLength
    if (size > 16384) { await reader.cancel(); throw new InputError(413,'Request exceeds 16 KiB.') }
    chunks.push(r.value)
  }
  const body = new Uint8Array(size)
  let i = 0
  for (const chunk of chunks) { body.set(chunk,i); i += chunk.length }
  let data: unknown
  try { data = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body)) }
  catch { throw new InputError(400,'Invalid JSON.') }
  object(data)
  return data
}

export async function identify(secret: string) {
  const hash = await crypto.subtle.digest('SHA-256',new TextEncoder().encode('overlap-v1:' + secret))
  return Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('').slice(0,32)
}

export async function handle(req: Request, viewerId: string, store: Storage, bus?: Bus): Promise<Response> {
  const reply = (data: unknown, status = 200) => Response.json(data,{status, headers:{'Cache-Control':'no-store'}})
  try {
    const url = new URL(req.url)
    const method = req.method
    const match = /^\/api\/polls(?:\/([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})(?:\/(vote|final|events))?)?$/.exec(url.pathname)
    requireValue(match, 'Page not found.',404)
    const [,id,sub] = match
    if (method !== 'GET') {
      const origin = req.headers.get('origin')
      let same = origin === null
      if (origin) {
        try {
          const parsed=new URL(origin)
          same=parsed.origin===origin && ['http:','https:'].includes(parsed.protocol) &&
            parsed.host===(req.headers.get('host') || url.host)
        } catch { same=false }
      }
      requireValue(req.headers.get('sec-fetch-site') !== 'cross-site' && same, 'Only same-origin changes are supported.',403)
    }
    const envelope = (poll: Poll) => ({poll:view(poll,viewerId),viewerId})
    if (!id) {
      if (method === 'GET') return reply({polls:(await store.list(viewerId)).map(p=>view(p,viewerId)),
        viewerId, realtime:bus?'sse':'poll'})
      requireValue(method === 'POST','Unsupported method.',405)
      const poll = create(await readJSON(req),viewerId)
      await store.insert(poll)
      return reply(envelope(poll),201)
    }
    if (method === 'GET') {
      const poll = await store.read(id)
      requireValue(poll,'Poll not found. Check your invitation.',404)
      if (sub === 'events' && bus) return await bus.listen(id,req)
      requireValue(!sub,'Unsupported route.',404)
      return reply(envelope(poll))
    }
    const action = sub==='vote' && method==='DELETE' ? 'remove' :
      method === 'PUT' && (sub === 'final' || sub === 'vote') ? sub : null
    requireValue(action,'Unsupported method.',405)
    const data = action === 'remove' ? {} : await readJSON(req)
    // Rebase per-viewer votes only. A finalization must use the version the owner saw.
    for (let round=0; round<12; round++) {
      const poll = await store.read(id)
      requireValue(poll,'Poll not found.',404)
      const next = change(poll,viewerId,action,data)
      if (next === poll) return reply(envelope(poll))
      if (await store.replace(poll.version,next)) {
        if (bus) await bus.notify(id,next.version).catch(()=>console.warn('Live update unavailable'))
        return reply(envelope(next))
      }
      await new Promise(resolve=>setTimeout(resolve,Math.floor(Math.random()*(Math.min(80,2**round)))))
    }
    return reply({error:'Busy poll. Refresh and try again.'},409)
  } catch (error) {
    if (error instanceof InputError) return reply({error:error.message},error.status)
    throw error
  }
}
