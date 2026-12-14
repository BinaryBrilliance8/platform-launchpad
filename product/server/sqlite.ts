import type { Poll, Storage } from './domain'
type Statement = {
  bind(...args: (string|number)[]): Statement
  first():Promise<{body:string}|null>
  all(): Promise<{results:Array<{body:string}>}>
  run(): Promise<{meta:{changes:number}}>
}
export type D1 = { prepare(sql:string):Statement }
export function sqlite(db:D1): Storage {
  return {
    async read(id) {
      const row=await db.prepare("SELECT body FROM polls WHERE id=?").bind(id).first()
      return row ? JSON.parse(row.body) : null
    },
    async list(viewer) {
      const rows=await db.prepare(`SELECT body FROM polls p WHERE owner=? OR EXISTS(
        SELECT 1 FROM json_each(p.body,'$.participants') v WHERE json_extract(v.value,'$.id')=?
      ) ORDER BY updated DESC LIMIT 20`).bind(viewer,viewer).all()
      return rows.results.map(r=>JSON.parse(r.body) as Poll)
    },
    async insert(p) {
      await db.prepare('INSERT INTO polls(id,owner,version,updated,body) VALUES(?,?,?,?,?)')
        .bind(p.id,p.ownerId,p.version,p.updatedAt,JSON.stringify(p)).run()
    },
    async replace(old,p) {
      const result = await db.prepare('UPDATE polls SET version=?,updated=?,body=? WHERE id=? AND version=?')
        .bind(p.version,p.updatedAt,JSON.stringify(p),p.id,old).run()
      return result.meta.changes===1
    }
  }
}
