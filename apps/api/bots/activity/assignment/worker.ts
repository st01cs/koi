import { acceptAssignment } from '../../../../../modules/execution/index.ts'
import { Fault, type Context } from '../../../core.ts'
import { scope, tenant } from '../../../session.ts'
import { bot } from '../../access.ts'
import { enqueue } from '../../dispatch/index.ts'
import { automaticRoute } from '../../routing/index.ts'
import { pending, assignmentBlock } from './policy.ts'

type Assignment = { id: string; bot_id: string; issue_id: string; assignment_mode: 'accept' | 'execute' }

async function attempt(c: Context, w: Assignment) {
  const reason = await assignmentBlock(c, w.id, w.issue_id, w.assignment_mode)
  if (reason) return reason
  const issue = await c.issue(w.issue_id, true)
  if (!issue.ready) return 'NOT_READY'
  if (w.assignment_mode === 'accept') {
    await acceptAssignment(c, issue)
    await c.db.query(`update activity_wakes set state='handled',reason=null where id=$1`, [w.id])
    await c.event('activity.handled', issue.id, { wakeId: w.id, action: 'accept', botId: w.bot_id })
    return null
  }
  const acceptPending = issue.assignment === 'pending'
  const route = await automaticRoute(c, issue, acceptPending ? 'automatic' : 'rework')
  if (route.reason !== null) return route.reason
  await enqueue(c, issue, await bot(c, w.bot_id, 'self'), route.bindingId, {
    manual: false,
    acceptPending,
    wakeId: w.id,
  })
  return null
}

export async function processAssignments(service: Context) {
  const { db, workspace, actor } = service
  const { rows } = await db.query<Assignment>(`select w.id,w.bot_id,w.issue_id,p.assignment_mode ${pending}
    and w.state='ready' and coalesce(w.retry_at,w.due_at)<=clock_timestamp()
    order by coalesce(w.retry_at,w.due_at),w.id limit 16 for update of i,w skip locked for share of p skip locked`)
  for (const w of rows) {
    // Never use the automation principal to accept a user's assignment. A denied attempt
    // must not roll back other Bots' work or leave the session scoped to this Bot.
    await db.query('savepoint assignment_attempt')
    let reason: string | null
    try {
      const c = await tenant(db, { id: w.bot_id, name: '' }, workspace.id)
      reason = await attempt(c, w)
    } catch (error) {
      await db.query('rollback to savepoint assignment_attempt')
      if (!(error instanceof Fault)) throw error
      reason = error.code
    } finally {
      await scope(db, workspace.id, actor.id)
      await db.query('release savepoint assignment_attempt')
    }
    if (reason) await db.query('delete from bot_dispatches where assignment_wake_id=$1', [w.id])
    await db.query(
      `update activity_wakes set reason=$2,retry_at=clock_timestamp()+interval '5 seconds'
      where id=$1 and state='ready'`,
      [w.id, reason],
    )
  }
}
