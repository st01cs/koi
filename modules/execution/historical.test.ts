import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { expect, it } from 'vitest'
import { type Context, context } from '../../apps/api/core.ts'
import type { Actor } from '../../packages/contracts/index.ts'
import { register } from './index.ts'

const database = process.env.KOI_TEST_ADMIN_URL
it.skipIf(!database || !['localhost', '127.0.0.1'].includes(new URL(database).hostname))(
  'denies both review and verification by a mapped historical author, not an independent reviewer',
  async () => {
    const pool = new Pool({ connectionString: database })
    const db = await pool.connect()
    const workspace = { id: randomUUID(), name: 'Upgrade', role: 'member', botModel: true }
    const legacy = randomUUID(),
      bot = randomUUID(),
      reviewer = randomUUID()
    const ops = new Map<string, (c: Context) => Promise<unknown>>()
    register((_, path, handle) => ops.set(path, handle))
    try {
      await db.query('begin')
      await db.query(`insert into spaces(id,name,bot_model) values($1,'Upgrade',true)`, [workspace.id])
      await db.query(`select set_config('app.workspace_id',$1,true),set_config('app.actor_id',$2,true)`, [
        workspace.id,
        legacy,
      ])
      await db.query(
        `insert into members(actor_id,name,type,role) values($1,'Original','agent','member'),($2,'Mapped','bot','member'),($3,'Independent','human','member')`,
        [legacy, bot, reviewer],
      )
      await db.query(`insert into bots(actor_id,state) values($1,'active')`, [bot])
      await db.query(`insert into legacy_identity_map(legacy_actor_id,bot_id) values($1,$2)`, [legacy, bot])
      await db.query('set local role app')
      const project = (
        await db.query(
          `insert into projects(key,name,statuses,transitions) values ('OLD','Legacy','{"To Do"}','{}') returning id`,
        )
      ).rows[0]
      const actor = async (id: string) => {
        await db.query(`select set_config('app.actor_id',$1,true)`, [id])
        const row = (
          await db.query<Actor>(
            'select actor_id as id,name,type,status,capabilities,role from members where actor_id=$1',
            [id],
          )
        ).rows[0]!
        return context(db, row, workspace)
      }
      const old = await actor(legacy)
      const issue = await old.create({ projectId: project.id, title: 'Migrated task' })
      const submission = await old.record(
        'submission',
        { status: 'open', revision: issue.revision, criteria: [], version: 1 },
        issue.id,
      )
      const apply = async (id: string, action: string) => {
        const c = await actor(id)
        c.params = { id: submission.id }
        c.body = { decision: 'approve' }
        return ops.get(`/submissions/:id/${action}`)!(c)
      }
      for (const action of ['review', 'verify'])
        await expect(apply(bot, action)).rejects.toMatchObject({ code: 'SELF_REVIEW' })
      await expect(apply(reviewer, 'review')).resolves.toMatchObject({ data: { decision: 'approve' } })
    } finally {
      await db.query('rollback')
      db.release()
      await pool.end()
    }
  },
)
