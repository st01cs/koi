import { fail, type Context, type Register } from '../../apps/api/core.ts'
import { collaboration } from './collaboration.ts'
import { member } from './common.ts'
import { reviews } from './delivery.ts'
import { discovery } from './discovery.ts'
import { expire, responsibility } from './responsibility.ts'
import { runs } from './runs.ts'

export function register(add: Register) {
  responsibility(add)
  discovery(add)
  runs(add)
  collaboration(add)
  reviews(add)
}
export async function tick(c: Context): Promise<void> {
  if (c.migrating) return
  const m = await member(c, c.actor.id, 'read')
  if (
    m.role !== 'admin' ||
    c.actor.type !== 'agent' ||
    !(await c.db.query('select 1 from spaces where id=$1 and system_id=$2', [c.workspace.id, c.actor.id])).rowCount
  )
    fail(403, 'SYSTEM_AGENT_REQUIRED')
  await expire(c)
}
export { acceptAssignment } from './responsibility.ts'
export { deliveryActions, start as startRun } from './runs.ts'
