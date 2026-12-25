import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { expect, test } from 'vitest'
import { context, type Context, type Json } from './core.ts'
import { register } from './routes.ts'

const database = process.env.DATABASE_URL
const local = database && ['localhost', '127.0.0.1'].includes(new URL(database).hostname)
test.skipIf(!local)('comment routes store only the summary on the owner and fence rich revisions', async () => {
  const pool = new Pool({ connectionString: database })
  const db = await pool.connect()
  try {
    await db.query('begin')
    const space = randomUUID(),
      author = randomUUID(),
      project = randomUUID(),
      issueId = randomUUID()
    await db.query(`select set_config('app.workspace_id',$1,true),set_config('app.actor_id',$2,true)`, [space, author])
    await db.query(`insert into spaces(id,name,bot_model) values(tenant(),'Synthetic comments',true)`)
    await db.query(`insert into members(actor_id,name,type,role) values(principal(),'Owner','human','admin')`)
    await db.query(
      `insert into projects(id,key,name,statuses,transitions) values ($1,'VIS','Test','{"To Do","Done"}','{"To Do":["Done"]}')`,
      [project],
    )
    await db.query(
      `insert into issues(id,key,project_id,title,type,status,priority,rank) values($1,'VIS-1',$2,'Storage','Task','To Do','High',1)`,
      [issueId, project],
    )
    const c = context(
      db,
      { id: author, type: 'human', status: 'active', role: 'admin', name: 'Owner', capabilities: [] },
      { id: space, name: 'Synthetic comments', role: 'admin', botModel: true },
    )
    const handlers = new Map<string, (c: Context) => Promise<unknown>>()
    register((method, path, fn) => handlers.set(`${method} ${path}`, fn))
    function call(route: string, body: Json = {}) {
      c.body = body
      return handlers.get(route)!(c)
    }
    const content = {
      blocks: [
        { type: 'text', text: 'Overview' },
        { type: 'visual', summary: 'Two tasks', source: 'root = Metric("Tasks", 2)' },
      ],
    }
    const created = (await call('POST /records', { kind: 'comment', issueId, data: { body: 'ignored', content } })) as {
      id: string
    }
    expect(created).toMatchObject({ contentVersion: 1, data: { body: 'Overview\n\nTwo tasks' } })
    expect(created).not.toHaveProperty('data.content')
    c.params = { id: created.id }
    c.query = { issueId, kind: 'comment' }
    expect(await call('GET /records')).toMatchObject({ items: [{ data: { content } }] })
    const edit = 'PATCH /records/:id'
    const change = { contentVersion: 1, data: { content: { blocks: [{ type: 'text', text: 'Correction' }] } } }
    expect(await call(edit, change)).toMatchObject({ contentVersion: 2, data: { body: 'Correction' } })
    await expect(call(edit, change)).rejects.toThrow('VERSION_CONFLICT')
    await expect(call(edit, { data: { body: 'plain' } })).rejects.toThrow('VERSION_CONFLICT')
    await call(edit, { contentVersion: 2, data: { body: 'plain' } })
    const detail = 'GET /records/:id/content'
    await expect(call(detail)).rejects.toThrow('CONTENT_NOT_FOUND')
    c.query = { revision: '1' }
    expect(await call(detail)).toMatchObject(content)
    await call('DELETE /records/:id')
    await expect(call(detail)).rejects.toThrow('CONTENT_NOT_FOUND')
  } finally {
    await db.query('rollback')
    db.release()
    await pool.end()
  }
})
