import { randomBytes } from 'node:crypto'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { startRun } from '../../../../modules/execution/index.ts'
import { directives } from '../../../../packages/operations/home.ts'
import { fail, type Register } from '../../core.ts'
import { digest } from '../../routes.ts'
import { scope, tenant } from '../../session.ts'
import { executionNotes } from '../memory/index.ts'
import { bot } from '../access.ts'

export function register(add: Register) {
  add('POST', '/issues/:ref/dispatch', async (c) => {
    const { bindingId, version } = z.strictObject({ bindingId: z.uuid(), version: z.int().positive() }).parse(c.body)
    const issue = await c.issue(c.params.ref!, true)
    if (c.actor.type !== 'bot' || issue.assigneeId !== c.actor.id || issue.assignment !== 'accepted')
      fail(403, 'NOT_ACCEPTED')
    if (issue.version !== version) fail(409, 'VERSION_CONFLICT')
    if (!issue.ready) fail(409, 'NOT_READY')
    const owner = await bot(c, c.actor.id, 'self')
    await c.db.query(
      `delete from bot_dispatches where issue_id=$1 and (expires_at<=now() or issue_version<>$2 or bot_id<>principal())`,
      [issue.id, version],
    )
    const job = (
      await c.db.query(
        `insert into bot_dispatches(issue_id,issue_version,bot_version,binding_id,binding_generation,device_generation,connection_generation,config_version)
 select $1,$2,$3,b.id,b.generation,d.generation,m.generation,(select max(version) from agent_config_revisions where agent_id=b.agent_id)
 from routing_bindings b join routing_devices d on d.id=b.runner_id join routing_connections m on m.id=b.connection_id
 where b.bot_id=principal() and b.id=$4 and b.project_id=$5 and b.state='active' and not d.revoked and m.state='active'
 and b.valid_until>now() and not exists(select from runs where issue_id=$1 and status in ('running','suspended'))
 returning id,expires_at as "expiresAt"`,
        [issue.id, version, owner.version, bindingId, issue.projectId],
      )
    ).rows[0]
    if (!job) fail(409, 'DISPATCH_UNAVAILABLE')
    await c.event('dispatch.requested', issue.id, { bindingId, dispatchId: job.id })
    return job
  })
  add('DELETE', '/issues/:ref/dispatch', async (c) => {
    const issue = await c.issue(c.params.ref!, true)
    if (!c.admin && issue.assigneeId !== c.actor.id) fail(403, 'FORBIDDEN')
    const removed = await c.db.query('delete from bot_dispatches where issue_id=$1', [issue.id])
    if (removed.rowCount) await c.event('dispatch.withdrawn', issue.id)
    return { withdrawn: !!removed.rowCount }
  })
}

// A device may only redeem an explicit, short-lived authorization from the assignee.
export async function lease(db: PoolClient, workspace: unknown, deviceId: string, body: unknown) {
  const space = z.uuid().parse(workspace)
  const { credential, bindingId } = z
    .strictObject({ credential: z.string().min(32).max(128), bindingId: z.uuid() })
    .parse(body)
  await scope(db, space, '')
  const route = (
    await db.query(
      `select b.bot_id,b.agent_id,b.generation,d.generation as device_version,m.generation as connection_version
 from routing_devices d join routing_bindings b on d.id=b.runner_id join routing_connections m on m.id=b.connection_id
 where d.id=$1 and d.credential_digest=$2 and d.valid_until>clock_timestamp() and not d.revoked and b.id=$3 and b.state='active' and b.valid_until>clock_timestamp()`,
      [z.uuid().parse(deviceId), digest(credential), bindingId],
    )
  ).rows[0]
  if (!route) fail(403, 'DEVICE_DENIED')
  const c = await tenant(db, { id: route.bot_id, name: '' }, space)
  if (!c.workspace.botModel || !['member', 'admin'].includes(c.actor.role) || c.actor.type !== 'bot')
    fail(403, 'DEVICE_DENIED')
  const job = (
    await db.query(
      `select j.* from bot_dispatches j join issues i on i.id=j.issue_id join bots b on b.actor_id=j.bot_id
 where j.binding_id=$1 and j.bot_id=principal() and j.expires_at>now() and j.issue_version=i.version and j.bot_version=b.version and b.state='active'
 and j.binding_generation=$2 and j.device_generation=$3 and j.connection_generation=$4 order by j.id limit 1 for update of j skip locked`,
      [bindingId, route.generation, route.device_version, route.connection_version],
    )
  ).rows[0]
  if (!job) return { job: null }
  c.params = { ref: job.issue_id }
  c.body = { version: job.issue_version, bindingId, agentId: route.agent_id, credential }
  const run = await startRun(c)
  if (
    !run.data ||
    run.data.configVersion !== job.config_version ||
    run.data?.deviceGeneration !== job.device_generation ||
    run.data?.bindingGeneration !== job.binding_generation ||
    run.data?.connectionGeneration !== job.connection_generation
  )
    fail(409, 'DISPATCH_STALE')
  const token = randomBytes(32).toString('base64url')
  await db.query(
    `insert into credentials(digest,actor_id,space_id,scope,expires_at) select $1,actor_id,tenant(),'run:'||id,lease_until from runs where id=$2`,
    [digest(token), run.id],
  )
  await db.query('delete from bot_dispatches where id=$1', [job.id])
  const files = await db.query(
    `select h.path,h.content,h.version from bot_home_versions h join jsonb_to_recordset($1::jsonb) as s(path text,version int) using(path,version) where h.bot_id=principal() and h.path=any($2)`,
    [JSON.stringify(run.data.home), directives],
  )
  const issue = await c.issue(run.issueId)
  const memories = await executionNotes(c, issue.projectId, run.data.manifest)
  return { job: { token, run, issue, directives: files.rows, memories } }
}
