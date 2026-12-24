import { tick as activity } from '../api/bots/activity/index.ts'
import { tick as chat } from '../api/bots/chat/index.ts'
import type { PoolClient } from 'pg'
import { scope, tenant } from '../api/session.ts'
import { tick as migration } from '../../modules/migration/index.ts'
import { tickRules } from '../../modules/automation/index.ts'

// A v2 system ID is a service principal, not a member. Only switch to a
// business actor for a previously authorized job, never to a default admin.
export async function botJob(db: PoolClient, space: string, system: string, queue: string) {
  await scope(db, space, system)
  await db.query(`select set_config('app.service',$1,true)`, [queue])
  if (queue === 'execution') {
    await db.query(`with expired as (select id from runs where status='running' and lease_until<=clock_timestamp() order by lease_until limit 100 for update skip locked),
 lost as (update runs set status='lost',updated_at=clock_timestamp() where id in(select id from expired) returning actor_id,issue_id,id)
 insert into events(action,actor_id,issue_id,project_id,data) select 'run.lost',l.actor_id,l.issue_id,i.project_id,jsonb_build_object('schemaVersion',2,'runId',l.id,'source','lease-monitor','serviceId',principal()) from lost l join issues i on i.id=l.issue_id`)
    return
  }
  if (queue === 'migration') {
    const next = (
      await db.query(
        `select j.id,j.actor_id,m.role,m.type,m.status,exists(select from project_roles p where p.actor_id=j.actor_id and p.project_id=j.project_id and p.role='none') denied from jira_jobs j join members m on m.actor_id=j.actor_id where j.status in ('reading','running') and j.available_at<=now() order by j.updated_at,j.id limit 1 for update of j skip locked`,
      )
    ).rows[0]
    if (!next) return
    if (next.denied || next.type !== 'human' || next.role !== 'admin' || next.status !== 'active') {
      await db.query(`update jira_jobs set status='failed',error='Import administrator access revoked' where id=$1`, [
        next.id,
      ])
      return
    }
    await migration(await tenant(db, { id: next.actor_id, name: '' }, space))
    return
  }
  if (queue === 'automation') {
    const automation = (
      await db.query(
        `select actor_id from bots join members using(workspace_id,actor_id) where kind='automation' and state='active' and role='member' and status='active'`,
      )
    ).rows[0]
    if (!automation) return
    const c = await tenant(db, { id: automation.actor_id, name: '' }, space)
    await chat(c)
    await tickRules(c)
    await activity(c)
  }
}
