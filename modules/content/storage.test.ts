import { randomUUID } from 'node:crypto'
import { Pool, type PoolClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ContentDocument } from '../../packages/contracts/visual.ts'
import { readContent, readContents, readPreviews, readDraft, saveContent, saveDraft } from './storage.ts'

const database = process.env.DATABASE_URL
const local = database && ['localhost', '127.0.0.1'].includes(new URL(database).hostname)
const pool = new Pool({ connectionString: database })
const workspace = randomUUID(),
  other = randomUUID(),
  author = randomUUID(),
  reader = randomUUID(),
  issue = randomUUID(),
  project = randomUUID()
const document: ContentDocument = {
  version: 1,
  blocks: [
    { type: 'text', text: 'Overview' },
    { type: 'visual', summary: 'Two tasks', source: 'root = BarChart("Tasks", "tasks", "name", "count")' },
  ],
  datasets: { tasks: [{ name: 'Done', count: 2 }] },
}
const changed: ContentDocument = { version: 1, blocks: [{ type: 'text', text: 'Correction' }] }
async function tx<T>(fn: (c: { db: PoolClient }) => Promise<T>, actor = author, space = workspace) {
  const db = await pool.connect()
  try {
    await db.query('begin')
    await db.query(`select set_config('app.workspace_id',$1,true),set_config('app.actor_id',$2,true)`, [space, actor])
    const result = await fn({ db })
    await db.query('commit')
    return result
  } catch (error) {
    await db.query('rollback')
    throw error
  } finally {
    db.release()
  }
}
async function comment(db: PoolClient, recordId: string) {
  await db.query(
    `insert into records(id,kind,actor_id,data,project_id,issue_id) values($1,'comment',principal(),'{"body":"legacy"}',$2,$3)`,
    [recordId, project, issue],
  )
}
describe.skipIf(!local)('content revisions on isolated PostgreSQL', () => {
  beforeAll(async () => {
    for (const space of [workspace, other])
      await tx(
        async ({ db }) => {
          await db.query(`insert into spaces(id,name,system_id) values($1,'Content test',$2)`, [space, randomUUID()])
          await db.query(
            `insert into members(actor_id,name,type,role) values($1,'Author','human','member'),($2,'Reader','human','member')`,
            [author, reader],
          )
        },
        author,
        space,
      )
    await tx(async ({ db }) => {
      await db.query(
        `insert into projects(id,key,name,statuses,transitions) values ($1,'VIS','Test','{"To Do","Done"}','{"To Do":["Done"]}')`,
        [project],
      )
      await db.query(
        `insert into issues(id,key,project_id,title,type,status,priority,rank) values($1,'VIS-1',$2,'Storage','Task','To Do','High',1)`,
        [issue, project],
      )
    })
  })
  afterAll(() => pool.end())
  it('round trips a document, scopes reads and prevents stale or foreign edits', async () => {
    const owner = { recordId: randomUUID() }
    await tx(async (c) => {
      await comment(c.db, owner.recordId)
      expect(await readContent(c, owner)).toBeUndefined()
      expect(await saveContent(c, owner, document)).toBe(1)
    })
    expect(await tx((c) => readContent(c, owner), reader)).toEqual(document)
    expect(await tx((c) => readContent(c, owner, 1), author, other)).toBeUndefined()
    expect(await pool.query('select from content_revisions')).toMatchObject({ rowCount: 0 })
    await expect(tx((c) => saveContent(c, owner, changed), reader)).rejects.toMatchObject({
      code: 'CONTENT_AUTHOR_REQUIRED',
    })
    expect(await tx((c) => saveContent(c, owner, document))).toBe(1)
    await expect(tx((c) => saveContent(c, owner, changed))).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
    const edit = () =>
      tx(async (c) => {
        await c.db.query(`update records set data='{"body":"edit"}' where id=$1`, [owner.recordId])
        return saveContent(c, owner, changed, 2)
      })
    const results = await Promise.allSettled([edit(), edit()])
    expect(results.filter((x) => x.status === 'fulfilled')).toEqual([{ status: 'fulfilled', value: 2 }])
    expect(await tx((c) => readContent(c, owner))).toEqual(changed)
    expect(await tx((c) => readContent(c, owner, 1))).toEqual(document)
    await tx(async (c) => {
      await c.db.query(`update records set data='{"body":"plain"}' where id=$1`, [owner.recordId])
      expect(await readContent(c, owner)).toBeUndefined()
      await c.db.query(`delete from records where id=$1`, [owner.recordId])
      expect(await readContent(c, owner, 1)).toBeUndefined()
    })
  })
  it('keeps large documents out of feeds and rechecks detail and history after project revocation', async () => {
    const owner = { recordId: randomUUID() }
    const long: ContentDocument = { version: 1, blocks: [{ type: 'text', text: 'large'.repeat(16000) }] }
    await tx(async (c) => {
      await comment(c.db, owner.recordId)
      await saveContent(c, owner, long)
    })
    expect((await tx((c) => readPreviews(c, [owner]), reader)).get(owner.recordId)).toEqual({ deferred: true })
    expect(await tx((c) => readContent(c, owner), reader)).toEqual(long)
    await tx(async ({ db }) => {
      await db.query(`insert into project_roles(project_id,actor_id,role) values($1,$2,'none')`, [project, reader])
    })
    try {
      expect(await tx((c) => readContent(c, owner), reader)).toBeUndefined()
      expect(await tx((c) => readContent(c, owner, 1), reader)).toBeUndefined()
    } finally {
      await tx(async ({ db }) => {
        await db.query('delete from project_roles where project_id=$1 and actor_id=$2', [project, reader])
      })
    }
  })
  it('projects current and historical reads without rewriting stored facts; blocks disabled submissions', async () => {
    const owner = { recordId: randomUUID() }
    await tx(async (c) => {
      await comment(c.db, owner.recordId)
      await saveContent(c, owner, document)
    })
    try {
      vi.stubEnv('KOI_VISUAL_RENDER', '0')
      vi.stubEnv('KOI_VISUAL_SUBMIT', '0')
      for (const revision of [undefined, 1]) {
        const projected = await tx((c) => readContent(c, owner, revision))
        expect(projected?.blocks[1]).toEqual({ type: 'text', text: 'Two tasks' })
        expect(projected?.datasets).toEqual({})
      }
      await expect(tx((c) => saveContent(c, owner, document))).rejects.toMatchObject({ code: 'VISUAL_SUBMIT_DISABLED' })
      await expect(tx((c) => saveDraft(c, randomUUID(), 1, 1, document))).rejects.toMatchObject({
        code: 'VISUAL_SUBMIT_DISABLED',
      })
    } finally {
      vi.unstubAllEnvs()
    }
    expect(await tx((c) => readContent(c, owner))).toEqual(document)
    await tx((c) =>
      c.db.query(`insert into project_roles(project_id,actor_id,role) values($1,$2,'none')`, [project, reader]),
    )
    expect(await tx((c) => readContent(c, owner, 1), reader)).toBeUndefined()
    await tx((c) => c.db.query(`delete from project_roles where project_id=$1 and actor_id=$2`, [project, reader]))
    expect(await tx((c) => readContent(c, owner, 1), reader)).toEqual(document)
  })
  it('rejects a missing dataset without leaving a comment', async () => {
    const owner = { recordId: randomUUID() }
    await expect(
      tx(async (c) => {
        await comment(c.db, owner.recordId)
        await saveContent(c, owner, { ...document, datasets: {} })
      }),
    ).rejects.toMatchObject({ code: 'INVALID_CONTENT' })
    expect((await tx((c) => c.db.query('select from records where id=$1', [owner.recordId]))).rowCount).toBe(0)
  })
  it('rolls back the owner, revision and outbox together', async () => {
    const owner = { recordId: randomUUID() }
    await expect(
      tx(async (c) => {
        await comment(c.db, owner.recordId)
        await saveContent(c, owner, document)
        await c.db.query(`insert into events(action,actor_id,data) values('record.comment',principal(),$1)`, [owner])
        throw Error('abort')
      }),
    ).rejects.toThrow('abort')
    await tx(async (c) => {
      expect(
        (
          await c.db.query(`select from records where id=$1 union all select from events where data=$2`, [
            owner.recordId,
            owner,
          ])
        ).rowCount,
      ).toBe(0)
      expect(await readContent(c, owner, 1)).toBeUndefined()
    })
  })
  it('AC-VIS-20 filters independent sections on every feed and history read without exposing existence', async () => {
    const owner = { roomId: randomUUID(), messageId: randomUUID() }
    const scoped = { ...changed, sections: [{ projectId: project, content: document }] }
    await tx(async (c) => {
      await c.db.query(
        `insert into chat_rooms(id,participant_ids,temporary) values($1,array[principal(),$2::uuid],true)`,
        [owner.roomId, reader],
      )
      await c.db.query(
        `insert into chat_messages(room_id,id,body,state,position,changed) values($1,$2,'Correction','complete',1,1)`,
        [owner.roomId, owner.messageId],
      )
      await saveContent(c, owner, scoped)
      expect(await saveContent(c, owner, scoped)).toBe(1)
    })
    expect(await tx((c) => readContent(c, owner), reader)).toEqual(scoped)
    await tx((c) =>
      c.db.query(`insert into project_roles(project_id,actor_id,role) values($1,$2,'none')`, [project, reader]),
    )
    try {
      expect(await tx((c) => readContent(c, owner), reader)).toEqual(changed)
      expect(await tx((c) => readContent(c, owner, 1), reader)).toEqual(changed)
      expect(await tx((c) => readContent(c, owner), author)).toEqual(scoped)
      expect((await tx((c) => c.db.query(`select from content_sections`), reader)).rowCount).toBe(0)
    } finally {
      await tx((c) => c.db.query('delete from project_roles where project_id=$1 and actor_id=$2', [project, reader]))
    }
    await tx((c) =>
      c.db.query(`update chat_messages set state='withdrawn',body=null,version=2 where id=$1`, [owner.messageId]),
    )
    expect(await tx((c) => readContent(c, owner, 1))).toBeUndefined()
  })
  it('keeps content on resolve and destroys history on withdrawal', async () => {
    const owner = { roomId: randomUUID(), messageId: randomUUID() }
    await tx(async (c) => {
      await c.db.query(
        `insert into chat_rooms(id,participant_ids,temporary) values($1,array[principal(),$2::uuid],true)`,
        [owner.roomId, reader],
      )
      await c.db.query(
        `insert into chat_messages(room_id,id,body,state,position,changed) values($1,$2,'body','complete',1,1)`,
        [owner.roomId, owner.messageId],
      )
      await saveContent(c, owner, document)
      await c.db.query(`update chat_messages set resolved=true,version=2 where id=$1`, [owner.messageId])
    })
    expect((await tx((c) => readContents(c, [owner]), reader)).get(owner.messageId)).toEqual(document)
    await tx((c) =>
      c.db.query(`update chat_messages set state='withdrawn',body=null,version=3 where id=$1`, [owner.messageId]),
    )
    expect(await tx((c) => readContent(c, owner, 1))).toBeUndefined()
    await expect(tx((c) => saveContent(c, owner, changed, 3))).rejects.toMatchObject({
      code: 'CONTENT_OWNER_NOT_FOUND',
    })
  })
  it('binds draft snapshots to the author and live run', async () => {
    const run = randomUUID()
    await tx(async (c) => {
      await c.db.query(
        `insert into runs(id,actor_id,issue_id,status,lease_until,revision,data) values($1,principal(),$2,'running',now()+interval '1 minute',1,'{"scope":"write"}')`,
        [run, issue],
      )
      await saveDraft(c, run, 1, 2, document)
    })
    expect(await tx((c) => readDraft(c, run, 1))).toEqual({ sequence: 2, document })
    expect(await tx((c) => readDraft(c, run, 1), reader)).toBeUndefined()
    try {
      vi.stubEnv('KOI_VISUAL_RENDER', '0')
      expect((await tx((c) => readDraft(c, run, 1)))?.document.blocks[1]).toEqual({ type: 'text', text: 'Two tasks' })
    } finally {
      vi.unstubAllEnvs()
    }
    await expect(tx((c) => saveDraft(c, run, 1, 1, changed))).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
    await expect(tx((c) => saveDraft(c, run, 2, 1, document))).rejects.toMatchObject({ code: 'CONTENT_LEASE_LOST' })
    await tx(async (c) => {
      await c.db.query(`update runs set status='suspended' where id=$1`, [run])
      await c.db.query(`update runs set status='running' where id=$1`, [run])
    })
    await expect(tx((c) => saveDraft(c, run, 1, 3, document))).rejects.toMatchObject({ code: 'CONTENT_LEASE_LOST' })
    await tx((c) => saveDraft(c, run, 2, 1, document))
    await tx((c) => c.db.query(`update runs set lease_until=now()-interval '1 second' where id=$1`, [run]))
    await expect(tx((c) => saveDraft(c, run, 2, 2, changed))).rejects.toMatchObject({ code: 'CONTENT_LEASE_LOST' })
    await tx((c) => c.db.query(`update runs set status='canceled' where id=$1`, [run]))
    expect(await tx((c) => readDraft(c, run, 2))).toBeUndefined()
    await expect(tx((c) => saveDraft(c, run, 1, 3, changed))).rejects.toMatchObject({ code: 'CONTENT_LEASE_LOST' })
  })
})
