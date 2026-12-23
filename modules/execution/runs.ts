import { z } from 'zod'
import { camel, fail, type Context, type Register } from '../../apps/api/core.ts'
import type { Issue, Run } from '../../packages/contracts/index.ts'
import {
  capable,
  checkVersion,
  isAdmin,
  load,
  member,
  parse,
  ready,
  references,
  terminal,
  text,
  uuid,
  version,
} from './common.ts'
import { claim, eligible, expire } from './responsibility.ts'
import { submit } from './delivery.ts'

const lease = `clock_timestamp()+interval '120 seconds'`
const startInput = z.object({
  claim: z.boolean().default(false),
  scope: z.enum(['read', 'write']).default('write'),
  runnerId: uuid.optional(),
  dispatchId: uuid.optional(),
  version,
})
const progress = z.object({
  summary: text,
  next: text.optional(),
  remaining: text.optional(),
  artifacts: references.optional(),
  resumeRef: text.optional(),
})
async function runner(c: Context, issue: Issue, data: Run['data']) {
  if (data?.runnerId || data?.dispatchId) {
    const { checkRunner } = await import('../automation/index.ts')
    await checkRunner(c, issue.id, data.runnerId, data.dispatchId)
  }
}
async function reserveCapacity(c: Context, issue: Issue, take = false) {
  const m = await member(c, c.actor.id, 'exclusive')
  if (take && !issue.assigneeId) issue = await claim(c, issue, m)
  if (issue.assigneeId !== c.actor.id || issue.assignment !== 'accepted') fail(403, 'NOT_ACCEPTED')
  eligible(m, issue)
  if (!(await ready(c, issue))) fail(409, 'NOT_READY')
  if ((await load(c)) >= m.capacity) fail(409, 'AT_CAPACITY')
  return issue
}
async function start(c: Context) {
  const { claim: take, version, ...data } = parse(startInput, c.body)
  let issue = await c.issue(parse(z.string().min(1), c.params.ref), true)
  checkVersion(issue, version)
  issue = await reserveCapacity(c, issue, take)
  await runner(c, issue, data)
  await expire(c, issue.id)
  const row = (
    await c.db.query(
      `insert into runs(issue_id,actor_id,status,lease_until,revision,data)
    values ($1,$2,'running',${lease},$3,$4) on conflict do nothing returning *`,
      [issue.id, c.actor.id, issue.revision, data],
    )
  ).rows[0]
  if (!row) fail(409, 'RUN_ACTIVE')
  await c.event('run.started', issue.id, { runId: row.id, revision: issue.revision, ...data })
  return camel<Run>(row)
}

const transitions = {
  heartbeat: 'running',
  suspend: 'suspended',
  resume: 'running',
  cancel: 'canceled',
  finish: 'succeeded',
} as const
const actions = ['heartbeat', 'suspend', 'resume', 'cancel', 'finish', 'checkpoint', 'memory', 'submit'] as const
type Action = (typeof actions)[number]
async function mutate(c: Context, action: Action) {
  const id = parse(uuid, c.params.id)
  const args = [c.workspace.id, id]
  const issueId = (await c.db.query('select issue_id from runs where workspace_id=$1 and id=$2', args)).rows[0]
    ?.issue_id
  if (!issueId) fail(404, 'RUN_NOT_FOUND')
  const issue = await c.issue(issueId, true)
  const m = await member(c, c.actor.id, action === 'resume' ? 'exclusive' : 'share')
  const row = (
    await c.db.query(
      `select *, lease_until>clock_timestamp() live from runs
    where workspace_id=$1 and id=$2 and issue_id=$3 for update`,
      [...args, issue.id],
    )
  ).rows[0]
  if (!row) fail(404, 'RUN_NOT_FOUND')
  const run = camel<Run>(row)
  if (run.actorId !== c.actor.id && !(action === 'cancel' && isAdmin(c, m))) fail(403, 'NOT_EXECUTOR')
  if (run.status === 'running' && !row.live) fail(409, 'LEASE_EXPIRED')
  const suspended = run.status === 'suspended'
  if (suspended ? !['resume', 'cancel'].includes(action) : run.status !== 'running' || action === 'resume')
    fail(409, 'STALE_RUN')
  if (action !== 'cancel') {
    if (issue.assigneeId !== run.actorId || issue.assignment !== 'accepted' || terminal(issue)) fail(409, 'STALE_RUN')
    if (!capable(m, issue)) fail(403, 'CAPABILITY_REQUIRED')
    if (run.data?.scope !== 'write' && action !== 'heartbeat') fail(403, 'RUN_READ_ONLY')
    if (action === 'resume') await reserveCapacity(c, issue)
    await runner(c, issue, run.data)
  }
  if (action === 'submit' || action === 'checkpoint' || action === 'memory') {
    const record =
      action === 'submit'
        ? await submit(c, issue, run)
        : await c.record(
            action,
            {
              ...parse(progress, c.body),
              shared: true,
              runId: id,
              revision: run.revision,
              currentRevision: issue.revision,
            },
            issue.id,
          )
    if (
      !(
        await c.db.query(
          `select 1 from runs where workspace_id=$1 and id=$2 and status='running' and lease_until>clock_timestamp()`,
          args,
        )
      ).rowCount
    )
      fail(409, 'LEASE_EXPIRED')
    return record
  }
  const input = parse(
    z.object({
      summary: text.optional(),
      reason: text.optional(),
      status: z.enum(['succeeded', 'failed']).optional(),
    }),
    c.body,
  )
  const status = action === 'finish' ? (input.status ?? 'succeeded') : transitions[action]
  const updated = (
    await c.db.query(
      `update runs set status=$3,lease_until=${status === 'running' ? lease : 'clock_timestamp()'},
    updated_at=clock_timestamp(),data=data||$4::jsonb where workspace_id=$1 and id=$2 and status=$5
    and (status='suspended' or lease_until>clock_timestamp()) returning *`,
      [...args, status, { summary: input.summary, reason: input.reason }, run.status],
    )
  ).rows[0]
  if (!updated) fail(409, 'LEASE_EXPIRED')
  const event = action === 'heartbeat' ? 'heartbeat' : action === 'resume' ? 'resumed' : status
  await c.event(`run.${event}`, issue.id, { runId: id, reason: input.reason })
  return {
    ...camel<Run>(updated),
    currentRevision: issue.revision,
    revisionChanged: issue.revision !== run.revision,
  }
}
export function runs(add: Register) {
  add('POST', '/issues/:ref/start', start)
  for (const action of actions) add('POST', `/runs/:id/${action}`, (c) => mutate(c, action))
  add('GET', '/runs/:id', async (c) => {
    await member(c, c.actor.id, 'read')
    const row = (
      await c.db.query('select * from runs where workspace_id=$1 and id=$2', [c.workspace.id, parse(uuid, c.params.id)])
    ).rows[0]
    if (!row) fail(404, 'RUN_NOT_FOUND')
    return camel<Run>(row)
  })
  add('GET', '/runs', async (c) => {
    await member(c, c.actor.id, 'read')
    const issueId = c.query.issueId ? (await c.issue(c.query.issueId)).id : null
    const { limit, offset } = parse(
      z.object({
        limit: z.coerce.number().int().min(1).max(500).default(100),
        offset: z.coerce.number().int().nonnegative().default(0),
      }),
      c.query,
    )
    const { rows } = await c.db.query(
      `select *,count(*) over()::int total from runs where workspace_id=$1 and ($2::uuid is null or issue_id=$2) order by id desc limit $3 offset $4`,
      [c.workspace.id, issueId, limit, offset],
    )
    return { items: rows.map(({ total, ...r }) => camel<Run>(r)), total: rows[0]?.total ?? 0 }
  })
}
