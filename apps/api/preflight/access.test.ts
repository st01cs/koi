import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { expect, it } from 'vitest'

const url = process.env.MIGRATION_TEST_DATABASE_URL
it.skipIf(!url || !['localhost', '127.0.0.1'].includes(new URL(url).hostname))(
  'only unrestricted human admins can inspect legacy identity facts for this workspace',
  async () => {
    const db = new Client({ connectionString: url! })
    const space = randomUUID(),
      other = randomUUID(),
      owner = randomUUID(),
      agent = randomUUID()
    await db.connect()
    try {
      await db.query('begin')
      const scope = (id: string, actor: string) =>
        db.query(`select set_config('app.workspace_id',$1,true),set_config('app.actor_id',$2,true)`, [id, actor])
      const facts = async () => (await db.query('select actor_id,shared from upgrade_identity_facts()')).rows
      await db.query(`insert into spaces(id,name) values ($1,'A'),($2,'B')`, [space, other])
      await scope(other, owner)
      await db.query(
        `insert into members(actor_id,type,name,role,status) values($1,'agent','Foreign','admin','suspended'),(uuidv7(),'agent','Private','member','active')`,
        [agent],
      )
      expect(await facts()).toEqual([])
      await scope(space, agent)
      await db.query(
        `insert into members(actor_id,type,name,role) values($1,'human','Owner','member'),($2,'agent','Local','admin')`,
        [owner, agent],
      )
      expect(await facts()).toEqual([])
      await scope(space, owner)
      expect(await facts()).toEqual([])
      await db.query(`update members set role='admin' where actor_id=principal()`)
      expect(await facts()).toEqual([{ actor_id: agent, shared: true }])
      await db.query(`insert into projects(key,name,statuses,transitions) values ('T','Restricted','{}','{}')`)
      await db.query(`insert into project_roles(project_id,actor_id,role) select id,principal(),'none' from projects`)
      expect(await facts()).toEqual([])
    } finally {
      await db.query('rollback')
      await db.end()
    }
  },
)
