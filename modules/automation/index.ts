import { type Register, type Context, fail } from '../../apps/api/core.ts'
import { runners, reconcile } from './runners.ts'
import { collect, execute, rules } from './rules.ts'
import { deliver, integrations } from './integrations.ts'
export { checkRunner } from './runners.ts'

export function register(add: Register) {
  runners(add)
  rules(add)
  integrations(add)
}
async function system(c: Context) {
  if (
    c.actor.type !== 'agent' ||
    c.actor.status !== 'active' ||
    !(await c.db.query(`select 1 from spaces where id=$1 and system_id=$2`, [c.workspace.id, c.actor.id])).rowCount
  )
    fail(403, 'SYSTEM_AGENT_REQUIRED')
}
export async function publish(c: Context) {
  if (c.migrating) return
  await system(c)
  await deliver(c)
}
export async function tick(c: Context): Promise<void> {
  if (c.migrating) return
  await system(c)
  if (
    !(await c.db.query('select pg_try_advisory_xact_lock(hashtextextended($1, 352)) ok', [c.workspace.id])).rows[0].ok
  )
    return
  await reconcile(c)
  await collect(c)
  await execute(c)
}
