import { z } from 'zod'
import { type Context, camel, fail, type Register } from '../../apps/api/core.ts'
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
import { advanceWorkflow, submit } from './delivery.ts'
import { checkpoint, controlLock, snapshot, validate } from './leased.ts'
import { acknowledge, consume, oversight, reconcile, request } from './oversight.ts'
import { assign, claim, eligible, expire } from './responsibility.ts'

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
  // Only the dispatch coordinator can authorize acceptance in the lease transaction.
  const accepting =
    (c.manualDispatch || c.automaticDispatch) &&
    c.workspace.botModel &&
    c.actor.type === 'bot' &&
    issue.assignment === 'pending'
  if (issue.assigneeId !== c.actor.id || (!accepting && issue.assignment !== 'accepted')) fail(403, 'NOT_ACCEPTED')
  eligible(m, issue)
  if (!(await ready(c, issue))) fail(409, 'NOT_READY')
  if (!(c.workspace.botModel && c.actor.type === 'bot') && (await load(c)) >= m.capacity) fail(409, 'AT_CAPACITY')
  return accepting ? assign(c, issue, c.actor.id, 'accept') : issue
}
export async function start(c: Context) {
  const { claim: take, version, ...legacy } = parse(startInput, c.body)
  const bot = c.workspace.botModel && c.actor.type === 'bot'
  if (bot) await controlLock(c)
  let issue = await c.issue(parse(z.string().min(1), c.params.ref), true)
  checkVersion(issue, version)
  issue = await reserveCapacity(c, issue, take)
  await expire(c, issue.id)
  const data = bot ? await snapshot(c, issue, legacy.scope) : legacy
  if (!bot) await runner(c, issue, legacy)
  const row = (
    await c.db.query(
      `insert into runs(issue_id,actor_id,status,lease_until,revision,data)
    values ($1,$2,'running',${lease},$3,$4) on conflict do nothing returning *`,
      [issue.id, c.actor.id, issue.revision, data],
    )
  ).rows[0]
  if (!row) fail(409, 'RUN_ACTIVE')
  await c.event('run.started', issue.id, {
    runId: row.id,
    revision: issue.revision,
    ...(bot ? { agentId: row.data.agentId, activityId: row.data.activityId, primaryId: row.data.primaryId } : legacy),
  })
  const run = camel<Run>(row)
  if (bot && c.automaticDispatch && run.data?.scope === 'write' && !run.data.primaryId && issue.status === 'To Do')
    await advanceWorkflow(c, issue, 'In Progress')
  return run
}

const transitions = {
  heartbeat: 'running',
  suspend: 'suspended',
  resume: 'running',
  cancel: 'canceled',
  finish: 'succeeded',
} as const
const actions = ['heartbeat', 'suspend', 'resume', 'cancel', 'finish', 'checkpoint', 'memory', 'submit'] as const
const additional = { acknowledge, 'tool-request': request, 'tool-use': consume, reconcile }
export function deliveryActions(add: Register) {
  oversight(add)
  for (const name of Object.keys(additional) as (keyof typeof additional)[])
    add('POST', `/runs/:id/${name}`, (c) => mutate(c, name))
}
type Action = (typeof actions)[number] | keyof typeof additional
function progressRecord(kind: 'checkpoint' | 'memory') {
  return async (c: Context, issue: Issue, run: Run) =>
    c.record(
      kind,
      {
        ...parse(progress, c.body),
        ...(c.workspace.botModel && c.actor.type === 'bot' && kind === 'checkpoint'
          ? await checkpoint(c, issue, run)
          : {}),
        shared: true,
        runId: run.id,
        revision: run.revision,
        currentRevision: issue.revision,
      },
      issue.id,
    )
}
const recordActions = {
  ...additional,
  submit,
  checkpoint: progressRecord('checkpoint'),
  memory: progressRecord('memory'),
}
function recordAction(action: Action): action is keyof typeof recordActions {
  return action in recordActions
}
async function mutate(c: Context, action: Action) {
  const id = parse(uuid, c.params.id)
  const bot = c.workspace.botModel && c.actor.type === 'bot'
  if (bot) await controlLock(c)
  else if (action in additional) fail(403, 'BOT_REQUIRED')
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
  if (bot) await validate(c, issue, run)
  if (run.data?.primaryId && ['submit', 'reconcile', 'memory'].includes(action)) fail(403, 'PRIMARY_REQUIRED')
  if (action !== 'cancel') {
    if (issue.assigneeId !== run.actorId || issue.assignment !== 'accepted' || terminal(issue)) fail(409, 'STALE_RUN')
    if (!capable(m, issue)) fail(403, 'CAPABILITY_REQUIRED')
    if (run.data?.scope !== 'write' && action !== 'heartbeat' && !(bot && action === 'finish'))
      fail(403, 'RUN_READ_ONLY')
    if (action === 'resume') {
      await reserveCapacity(c, issue)
      if (bot && (await load(c)) >= m.capacity) fail(409, 'AT_CAPACITY')
    }
    if (!bot) await runner(c, issue, run.data)
  }
  if (recordAction(action)) {
    const record = await recordActions[action](c, issue, run)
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
      artifacts: references.optional(),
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
      [
        ...args,
        status,
        {
          summary: input.summary,
          reason: input.reason,
          ...(bot && action === 'finish' ? { artifacts: input.artifacts } : {}),
          ...(c.workspace.botModel && action === 'cancel' ? { deviceStop: 'unconfirmed' } : {}),
        },
        run.status,
      ],
    )
  ).rows[0]
  if (!updated) fail(409, 'LEASE_EXPIRED')
  const event = action === 'heartbeat' ? 'heartbeat' : action === 'resume' ? 'resumed' : status
  await c.event(`run.${event}`, issue.id, { runId: id, reason: input.reason })
  const guidance =
    bot && action === 'heartbeat'
      ? (
          await c.db.query(
            `select * from records where issue_id=$1 and kind='guidance' and data->>'runId'=$2 and data->>'status'='sent' order by id`,
            [issue.id, id],
          )
        ).rows.map(camel)
      : undefined
  return {
    ...camel<Run>(updated),
    guidance,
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
