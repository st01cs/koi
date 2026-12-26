import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { afterAll, test } from 'vitest'
import { agent } from '../../../../packages/operations/routing.ts'
import { context } from '../../core.ts'
import { digest } from './devices.ts'

const database = process.env.MIGRATION_TEST_DATABASE_URL
export const scenario = test.skipIf(!database || !['localhost', '127.0.0.1'].includes(new URL(database).hostname))
const pool = new Pool({ connectionString: database })
afterAll(() => pool.end())

export async function fixture() {
  const db = await pool.connect()
  const close = async () => {
    await db.query('rollback')
    db.release()
  }
  // Keep both tenants visible in one transaction so the isolation test exercises row-level security.
  async function workspace() {
    const id = randomUUID(),
      space = randomUUID(),
      projectId = randomUUID()
    await db.query(`select set_config('app.workspace_id',$1,true),set_config('app.actor_id',$2,true)`, [space, id])
    await db.query(`insert into spaces(id,name,bot_model) values(tenant(),'Synthetic',true);
      insert into members(actor_id,name,type,role,capabilities) values(principal(),'Bot','bot','member','{sql}');
      insert into bots(actor_id,state) values(principal(),'active')`)
    await db.query(`insert into projects(id,key,name,statuses,transitions) values($1,'TST','Test','{"To Do"}','{}')`, [
      projectId,
    ])
    const c = context(
      db,
      { id, name: 'Bot', type: 'bot', role: 'member', status: 'active', capabilities: ['sql'] },
      { id: space, name: 'Synthetic', role: 'member', botModel: true },
    )
    const create = () =>
      c.create({ projectId, title: 'Test', assigneeId: id, fields: { requiredCapabilities: ['sql'] } })
    const issue = await create()
    c.params = { ref: issue.id }
    async function place(priority: number, manual = false, repository?: string, runnerId: string = randomUUID()) {
      const agentId = randomUUID(),
        bindingId = randomUUID(),
        connectionId = randomUUID(),
        credential = randomUUID()
      const config = agent.parse({
        mode: repository ? 'worktree' : 'scratch',
        name: 'Test',
        connectionId,
        model: 'local',
        priority,
        capabilities: ['sql'],
      })
      const report = {
        approved: [bindingId],
        approvedAgents: [agentId],
        backgroundAgents: [agentId],
        accepting: true,
        supportsRework: true,
        isolated: true,
        engines: ['codex'],
        modes: [config.mode],
        tools: [],
        slots: 1,
        profiles: [{ key: 'local', fingerprint: 'v1', status: 'ready' }],
      }
      await db.query(
        `insert into routing_devices(id,name,purpose,trust,slots,credential_digest,valid_until,last_seen,report)
        values($1,'Test','shared',1,1,$2,now()+interval '1 day',now(),$3)`,
        [runnerId, digest(credential), report],
      )
      await db.query(`insert into runner_links(bot_id,runner_id) values(principal(),$1)`, [runnerId])
      await db.query(`insert into agent_configs(bot_id,agent_id) values(principal(),$1)`, [agentId])
      await db.query(
        `insert into agent_placements(bot_id,agent_id,runner_id,profile,fingerprint,background,manual,daily_runs)
        values(principal(),$1,$2,'local','v1',true,$3,1)`,
        [agentId, runnerId, manual],
      )
      await db.query(`insert into routing_connections(bot_id,id,spec) values(principal(),$1,'{"engine":"codex"}')`, [
        connectionId,
      ])
      await db.query(
        `insert into agent_config_revisions(bot_id,agent_id,version,connection_id,config) values(principal(),$1,1,$2,$3)`,
        [agentId, connectionId, config],
      )
      await db.query(
        `insert into routing_bindings(id,bot_id,agent_id,runner_id,project_id,connection_id,model,mode,slots,valid_until,repository)
        values($1,principal(),$2,$3,$4,$5,'local',$6,1,now()+interval '1 day',$7)`,
        [bindingId, agentId, runnerId, projectId, connectionId, config.mode, repository],
      )
      return { bindingId, agentId, runnerId, credential, version: issue.version }
    }
    return { c, db, issue, place, create }
  }
  try {
    await db.query('begin')
    return { ...(await workspace()), workspace, close }
  } catch (error) {
    await close()
    throw error
  }
}
