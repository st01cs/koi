import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { expect, it } from 'vitest'
const url = process.env.MIGRATION_TEST_DATABASE_URL
it.skipIf(!url || !['localhost', '127.0.0.1'].includes(new URL(url).hostname))(
  'requires linked, tenant-scoped placements, a single default and one live agent per local profile',
  async () => {
    const db = new Client({ connectionString: url! })
    await db.connect()
    const bot = randomUUID(),
      space = randomUUID(),
      other = randomUUID(),
      station = randomUUID(),
      second = randomUUID(),
      agent = randomUUID(),
      another = randomUUID()
    const reject = async (code: string, sql: string, params: string[]) => {
      await db.query('savepoint attempt')
      await expect(db.query(sql, params)).rejects.toMatchObject({ code })
      await db.query('rollback to attempt')
    }
    try {
      await db.query('begin')
      await db.query(`insert into spaces(id,name) values($1,'A'),($2,'B')`, [space, other])
      await db.query(`select set_config('app.workspace_id',$1,true),set_config('app.actor_id',$2,true)`, [space, bot])
      await db.query(`insert into members(actor_id,name,type,role) values($1,'Atlas','bot','member')`, [bot])
      await db.query(`insert into bots(actor_id) values($1)`, [bot])
      await db.query(
        `insert into routing_devices(id,name,purpose,trust,slots) values($1,'One','shared',1,1),($2,'Two','shared',1,1)`,
        [station, second],
      )
      await db.query(`insert into agent_configs(bot_id,agent_id) values($1,$2),($1,$3)`, [bot, agent, another])
      const place = `insert into agent_placements(bot_id,runner_id,agent_id,profile,fingerprint,is_default) values($1,$2,$3,'codex-default','v1',$4)`
      await reject('23503', place, [bot, station, agent, 'true'])
      await db.query('insert into runner_links(bot_id,runner_id) values($1,$2),($1,$3)', [bot, station, second])
      await db.query(place, [bot, station, agent, 'true'])
      await reject('23505', place, [bot, station, another, 'false'])
      await reject('23505', place, [bot, second, agent, 'false'])
      await reject('23505', place, [bot, second, another, 'true'])
      await db.query(place, [bot, second, another, 'false'])
      await reject('42501', 'update agent_placements set runner_id=$1 where agent_id=$2', [second, agent])
      await db.query('set constraints all immediate')
      await reject('23503', 'insert into agent_configs(bot_id) values($1)', [bot])
      await db.query(`select set_config('app.workspace_id',$1,true)`, [other])
      expect((await db.query('select * from agent_placements')).rows).toEqual([])
      await reject('23503', 'insert into runner_links(bot_id,runner_id) values($1,$2)', [bot, second])
    } finally {
      await db.query('rollback')
      await db.end()
    }
  },
)
