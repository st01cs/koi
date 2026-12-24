import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const url = process.env.MIGRATION_TEST_DATABASE_URL

describe.skipIf(!url || !['localhost', '127.0.0.1'].includes(new URL(url).hostname))(
  'Bot identity in PostgreSQL',
  () => {
    const a = randomUUID(),
      b = randomUUID(),
      bot = randomUUID(),
      agent = randomUUID()
    let db: Client
    const scope = (workspace: string) => db.query(`select set_config('app.workspace_id',$1,true)`, [workspace])
    const member = `insert into members(actor_id,name,type,role) values($1,'Test',$2,'member')`
    const profile = 'insert into bots(actor_id) values($1)'
    const config = 'insert into agent_configs(agent_id,bot_id) values($1,$2)'

    async function rejected(code: string, sql: string, params: string[]) {
      await db.query('savepoint attempt')
      await expect(db.query(sql, params)).rejects.toMatchObject({ code })
      await db.query('rollback to attempt')
    }

    beforeEach(async () => {
      db = new Client({ connectionString: url! })
      await db.connect()
      await db.query('begin')
      await db.query(`insert into spaces(id,name) values($1,'A'),($2,'B')`, [a, b])
      await scope(a)
      await db.query(member, [bot, 'bot'])
      await db.query(profile, [bot])
    })

    afterEach(async () => {
      await db.query('rollback')
      await db.end()
    })

    it('reserves the Bot actor ID across workspaces without restricting legacy memberships', async () => {
      const human = randomUUID(),
        legacy = randomUUID()
      await db.query(member, [human, 'human'])
      await db.query(member, [legacy, 'agent'])
      await rejected('23503', profile, [human])
      await rejected('23503', profile, [legacy])
      await rejected('23503', profile, [randomUUID()])
      await rejected('23503', `update members set type='human' where actor_id=$1`, [bot])
      await rejected('23514', member, [randomUUID(), 'system'])
      await scope(b)
      await rejected('23505', member, [bot, 'bot'])
      await rejected('23P01', member, [bot, 'human'])
      await rejected('23P01', member, [legacy, 'bot'])
      await db.query(member, [human, 'human'])
      await db.query(member, [legacy, 'agent'])
    })

    it('allows several configs per Bot but not sharing or reassigning an Agent ID', async () => {
      const other = randomUUID()
      await db.query(member, [other, 'bot'])
      await rejected('23503', config, [agent, other])
      await db.query(profile, [other])
      await db.query(config, [agent, bot])
      await db.query('insert into agent_configs(bot_id) values($1)', [bot])
      await rejected('23505', config, [agent, other])
      await rejected('23514', config, [other, other])
      await rejected('42501', 'update agent_configs set bot_id=$1 where agent_id=$2', [other, agent])
      await rejected('42501', 'delete from agent_configs where agent_id=$1', [agent])
      expect((await db.query('select * from agent_configs where bot_id=$1', [bot])).rowCount).toBe(2)
      await scope(b)
      await rejected('23503', config, [randomUUID(), bot])
      const remote = randomUUID()
      await db.query(member, [remote, 'bot'])
      await db.query(profile, [remote])
      await rejected('23505', config, [agent, remote])
    })

    it('isolates reads, writes and foreign keys as the same connection changes workspace', async () => {
      await db.query(config, [agent, bot])
      for (const workspace of ['', b]) {
        await scope(workspace)
        expect((await db.query('select * from bots')).rows).toEqual([])
        expect((await db.query('select * from agent_configs')).rows).toEqual([])
        await rejected('42501', 'insert into bots(workspace_id,actor_id) values($1,$2)', [a, bot])
        await rejected('42501', 'insert into agent_configs(workspace_id,bot_id) values($1,$2)', [a, bot])
      }
      await rejected('23503', profile, [bot])
      await scope(a)
      expect((await db.query('select actor_id,state from bots')).rows).toEqual([{ actor_id: bot, state: 'draft' }])
      expect((await db.query('select agent_id from agent_configs')).rows).toEqual([{ agent_id: agent }])
    })

    it('does not let the runtime forge, redirect or erase a historical mapping', async () => {
      expect((await db.query('select * from legacy_identity_map')).rows).toEqual([])
      await rejected('42501', 'insert into legacy_identity_map(legacy_actor_id,bot_id) values($1,$2)', [
        randomUUID(),
        bot,
      ])
      await rejected('42501', 'update legacy_identity_map set bot_id=$1', [bot])
      await rejected('42501', 'delete from legacy_identity_map where bot_id=$1', [bot])
    })
  },
)
