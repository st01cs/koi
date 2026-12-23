import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { fail, readiness, type Context, type Register } from '../../apps/api/core.ts'
import type { Issue } from '../../packages/contracts/index.ts'
import {
  active,
  authorized,
  enabled,
  id,
  label,
  list,
  member,
  notify,
  param,
  parse,
  project,
  row,
  tags,
  unpaused,
} from './shared.ts'

const binding = z.object({ agentId: id, projectId: id, adapter: z.enum(['codex', 'claude']), requirements: tags })
const slots = z.int().min(1).max(64)
const key = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const reason = z.object({ reason: z.string().trim().min(1).max(512) })
const jobFields = 'id,status,issue_id,agent_id,run_id,created_at,error'
type Binding = {
  id: string
  runnerId: string
  projectId: string
  agentId: string
  adapter: string
  requirements: string[]
  environment: string[]
  capacity: number
  slots: number
}

async function bind(c: Context, runnerId: string) {
  const b = parse(binding, c.body)
  await project(c, b.projectId)
  await member(c, b.agentId, true)
  await authorized(c, b.agentId, b.projectId, false)
  row((await c.db.query('update au_runners set stopped=false where id=$1 returning id', [runnerId])).rows)
  const pairCode = randomBytes(32).toString('base64url')
  const result = await c.db.query(
    `insert into au_bindings(runner_id,agent_id,project_id,adapter,requirements,pair_hash) values($1,$2,$3,$4,$5,$6) returning id`,
    [runnerId, b.agentId, b.projectId, b.adapter, b.requirements, hash(pairCode)],
  )
  const bindingId = result.rows[0].id
  await c.event('runner.bound', null, { runnerId, bindingId, ...b })
  return { id: runnerId, bindingId, pairCode }
}
async function authenticate(c: Context) {
  const b = await c.db.query(
    `select b.id,b.runner_id,b.project_id,b.agent_id,b.adapter,b.requirements,b.environment,b.slots,r.capacity
 from au_bindings b join au_runners r on r.id=b.runner_id where b.id=$1 and b.agent_id=$2 and b.key_hash=$3 and b.status='paired' and not r.stopped for update of r,b`,
    [param(c), c.actor.id, hash(parse(key, c.body.credential))],
  )
  if (c.actor.type !== 'agent' || !b.rowCount) fail(403, 'BINDING_DENIED')
  await authorized(c, c.actor.id, b.rows[0].project_id, false)
  return row<Binding>(b.rows)
}
export async function checkRunner(c: Context, issueId: string, runnerId: unknown, dispatchId: unknown) {
  const result = await c.db.query(
    `select 1 from au_jobs j join au_bindings b on b.id=j.binding_id join au_runners r on r.id=b.runner_id
 join issues i on i.id=j.issue_id and i.project_id=b.project_id and i.assignee_id=b.agent_id
 where j.id=$1 and j.issue_id=$2 and r.id=$3 and j.agent_id=$4 and b.agent_id=$4 and b.status='paired' and not r.stopped
 and i.fields#>'{jira,automation}' is distinct from 'false'::jsonb and not exists(select from project_roles where actor_id=j.agent_id and project_id=j.project_id and role='none') and j.status in ('leased','running') and j.until_at>clock_timestamp() and j.revision=i.revision and ${active('j.project_id')} for share of j,b,r`,
    [parse(id, dispatchId), issueId, parse(id, runnerId), c.actor.id],
  )
  if (!result.rowCount || !(await c.issue(issueId)).ready) fail(409, 'STALE_DISPATCH')
}
function required(issue: Issue, name: string) {
  return parse(tags, issue.fields[name])
}
export async function enqueue(c: Context, issue: Issue, agentId: string, requirements: string[], manual = false) {
  if (!enabled(issue)) fail(409, 'MIGRATION_PAUSED')
  await authorized(c, agentId, issue.projectId, false)
  await unpaused(c, issue.projectId)
  const m = await member(c, agentId, true)
  if (issue.assigneeId !== agentId || !required(issue, 'requiredCapabilities').every((v) => m.capabilities.includes(v)))
    fail(409, 'AGENT_MISMATCH')
  if (manual && !issue.ready) fail(409, 'ISSUE_NOT_READY')
  if (
    manual &&
    !(
      await c.db.query(`select 1 from au_bindings where agent_id=$1 and project_id=$2 and status<>'revoked'`, [
        agentId,
        issue.projectId,
      ])
    ).rowCount
  )
    fail(409, 'NO_BINDING')
  const busy = await c.db.query(`select id from runs where issue_id=$1 and status in ('running','suspended')`, [
    issue.id,
  ])
  if (busy.rowCount) {
    if (manual) fail(409, 'ALREADY_RUNNING')
    await notify(c, issue.id, issue.projectId, agentId, `Wake: ${issue.key}`)
    return { id: busy.rows[0].id, status: 'running' }
  }
  const result = await c.db.query(
    `insert into au_jobs(issue_id,agent_id,project_id,requirements) values($1,$2,$3,$4) on conflict do nothing returning id,status`,
    [issue.id, agentId, issue.projectId, requirements],
  )
  if (result.rowCount) {
    await c.event('dispatch.queued', issue.id, { agentId, dispatchId: result.rows[0].id })
    return result.rows[0]
  }
  const existing = await c.db.query(
    `select id,status,requirements from au_jobs where issue_id=$1 and agent_id=$2 and status in ('queued','leased','running')`,
    [issue.id, agentId],
  )
  if (!existing.rowCount || requirements.some((v) => !existing.rows[0].requirements.includes(v)))
    fail(409, 'DISPATCH_CONFLICT')
  return existing.rows[0]
}
async function poll(c: Context) {
  const b = await authenticate(c)
  const report = parse(z.object({ environment: tags, slots: slots.default(1) }), c.body)
  if (!report.environment.includes(b.adapter)) fail(409, 'ADAPTER_MISMATCH')
  await c.db.query('update au_bindings set last_seen=now(),environment=$2,slots=$3 where id=$1', [
    b.id,
    report.environment,
    report.slots,
  ])
  const load = (
    await c.db.query(
      `select count(*) as occupied,count(*) filter(where j.binding_id=$2) as local from au_jobs j join au_bindings b on b.id=j.binding_id where b.runner_id=$1 and j.status in ('leased','running') and j.until_at>now()`,
      [b.runnerId, b.id],
    )
  ).rows[0]
  if (
    load.occupied >= b.capacity ||
    load.local >= report.slots ||
    !b.requirements.every((v) => report.environment.includes(v))
  )
    return { job: null }
  const queue = await c.db.query(
    `select j.id,j.issue_id from au_jobs j join issues i on i.id=j.issue_id where j.status='queued' and j.agent_id=$1 and j.project_id=$2 and j.requirements <@ $3::text[] and ${active('j.project_id')}
 and i.assignee_id=j.agent_id and i.fields#>'{jira,automation}' is distinct from 'false'::jsonb
 and (${readiness.replace(/ as ready$/, '')})
 and coalesce(i.fields->'requiredEnvironment','[]'::jsonb)<@to_jsonb($3::text[])
 and coalesce(i.fields->'requiredCapabilities',i.fields->'capabilities','[]'::jsonb)<@to_jsonb($4::text[])
 and not exists(select 1 from runs where issue_id=i.id and status in ('running','suspended'))
 order by case i.priority when 'Urgent' then 1 when 'High' then 2 else 3 end,j.created_at limit 20 for update of j skip locked`,
    [c.actor.id, b.projectId, report.environment, c.actor.capabilities],
  )
  for (const j of queue.rows) {
    const issue = await c.issue(j.issue_id)
    if (
      !enabled(issue) ||
      issue.projectId !== b.projectId ||
      !issue.ready ||
      !required(issue, 'requiredCapabilities').every((v) => c.actor.capabilities.includes(v)) ||
      !required(issue, 'requiredEnvironment').every((v) => report.environment.includes(v))
    )
      continue
    await c.db.query(
      `update au_jobs set status='leased',binding_id=$2,revision=$3,until_at=now()+interval '45 seconds' where id=$1`,
      [j.id, b.id, issue.revision],
    )
    await c.event('dispatch.leased', issue.id, { dispatchId: j.id, bindingId: b.id })
    return {
      job: { id: j.id, issueId: issue.id, revision: issue.revision, runnerId: b.runnerId, adapter: b.adapter },
    }
  }
  return { job: null }
}
async function report(c: Context) {
  const b = await authenticate(c)
  const input = parse(
    z.object({
      dispatchId: id,
      runId: id.optional(),
      status: z.enum(['running', 'finished', 'failed']),
      worktree: z
        .string()
        .regex(/^runner\/[a-f0-9-]{36}$/)
        .optional(),
      base: z
        .string()
        .regex(/^[a-f0-9]{40,64}$/)
        .optional(),
    }),
    c.body,
  )
  const job = row<{ issueId: string; runId: string | null; status: string }>(
    (
      await c.db.query(
        `select issue_id,run_id,status from au_jobs where id=$1 and binding_id=$2 and until_at>clock_timestamp() and status in ('leased','running') for update`,
        [input.dispatchId, b.id],
      )
    ).rows,
  )
  if (job.runId && job.runId !== input.runId) fail(409, 'STALE_DISPATCH')
  if (input.status !== 'failed' || input.runId) {
    await checkRunner(c, job.issueId, b.runnerId, input.dispatchId)
    const run = await c.db.query(
      `select status,lease_until>now() as live from runs where id=$1 and actor_id=$2 and issue_id=$3 and data->>'runnerId'=$4 and data->>'dispatchId'=$5`,
      [input.runId, c.actor.id, job.issueId, b.runnerId, input.dispatchId],
    )
    if (
      !run.rowCount ||
      (input.status === 'running' && (!run.rows[0].live || run.rows[0].status !== 'running')) ||
      (input.status === 'finished' && run.rows[0].status !== 'succeeded')
    )
      fail(409, 'STALE_RUN')
  }
  await c.db.query(`update au_jobs set status=$2,run_id=$3,until_at=now()+interval '45 seconds' where id=$1`, [
    input.dispatchId,
    input.status,
    input.runId,
  ])
  if (input.worktree) await c.event('dispatch.worktree', job.issueId, { ...input, bindingId: b.id })
  if (job.status !== input.status) await c.event(`dispatch.${input.status}`, job.issueId, { ...input, bindingId: b.id })
  return { ok: true }
}
export async function reconcile(c: Context) {
  const expired = await c.db.query(
    `update au_jobs j set status='expired',error='LEASE_OR_ASSIGNMENT_LOST' where (status in ('leased','running') and until_at<=now()) or (status='queued' and not exists(select 1 from issues i where i.id=j.issue_id and i.assignee_id=j.agent_id and i.project_id=j.project_id)) returning id,issue_id,agent_id,project_id,requirements,binding_id,run_id`,
  )
  for (const j of expired.rows) {
    await c.event('dispatch.expired', j.issue_id, { dispatchId: j.id })
    if (j.binding_id && !j.run_id)
      await c.db.query(
        `insert into au_jobs(issue_id,agent_id,project_id,requirements)
   select id,assignee_id,project_id,$3 from issues i where i.id=$1 and assignee_id=$2 and ${active('i.project_id')}
   and i.fields#>'{jira,automation}' is distinct from 'false'::jsonb
   and not exists(select from project_roles where actor_id=$2 and project_id=i.project_id and role='none')
   and not exists(select from runs where issue_id=i.id and data->>'dispatchId'=$4) on conflict do nothing`,
        [j.issue_id, j.agent_id, j.requirements, j.id],
      )
  }
}
export function runners(add: Register) {
  add(
    'GET',
    '/runners',
    (c) =>
      list(
        c,
        `select r.id,r.name,r.capacity,max(b.last_seen) as last_seen,
 case when r.stopped then 'stopped' when max(b.last_seen)>now()-interval '45 seconds' then 'online' when max(b.last_seen) is null then 'pending' else 'offline' end as status,
 array(select distinct unnest(x.environment) from au_bindings x where x.runner_id=r.id and x.project_id in(select id from projects) and x.status='paired') as environment,
 coalesce(jsonb_agg(jsonb_build_object('id',b.id,'agentId',b.agent_id,'projectId',b.project_id,'adapter',b.adapter,'requirements',b.requirements,'status',b.status)) filter(where b.id is not null),'[]') bindings
 from au_runners r left join au_bindings b on b.runner_id=r.id where b.project_id in(select id from projects) group by r.id order by r.id desc`,
      ),
    'admin',
  )
  add(
    'POST',
    '/runners',
    async (c) => {
      const r = parse(z.object({ name: label, capacity: slots.default(1) }), c.body)
      const runner = (
        await c.db.query('insert into au_runners(name,capacity) values($1,$2) returning id', [r.name, r.capacity])
      ).rows[0]
      return bind(c, runner.id)
    },
    'admin',
  )
  add('POST', '/runners/:id/bindings', (c) => bind(c, param(c)), 'admin')
  add('POST', '/bindings/:id/pair', async (c) => {
    const credentials = parse(z.object({ pairCode: key, credential: key, adapter: binding.shape.adapter }), c.body)
    if (c.actor.type !== 'agent') fail(403, 'BINDING_DENIED')
    const paired = await c.db.query(
      `update au_bindings set status='paired',pair_hash=null,key_hash=$1 where id=$2 and agent_id=$3 and adapter=$4 and
  ((status='pending' and expires_at>now() and pair_hash=$5) or (status='paired' and key_hash=$1)) returning runner_id,project_id`,
      [hash(credentials.credential), param(c), c.actor.id, credentials.adapter, hash(credentials.pairCode)],
    )
    if (!paired.rowCount) fail(403, 'BINDING_DENIED')
    await authorized(c, c.actor.id, paired.rows[0].project_id, false)
    await c.event('runner.paired', null, { bindingId: param(c) })
    return row(paired.rows)
  })
  add('POST', '/bindings/:id/poll', poll)
  add('POST', '/bindings/:id/report', report)
  for (const stop of [true, false])
    add(
      'POST',
      stop ? '/runners/:id/stop' : '/bindings/:id/revoke',
      async (c) => {
        const data = parse(reason, c.body),
          target = param(c)
        if (
          (
            await c.db.query(
              `select from au_bindings where ${stop ? 'runner_id' : 'id'}=$1 and project_id not in(select id from projects)`,
              [target],
            )
          ).rowCount
        )
          fail(403, 'PROJECT_DENIED')
        if (stop) row((await c.db.query('update au_runners set stopped=true where id=$1 returning id', [target])).rows)
        const bindings = await c.db.query(
          `update au_bindings set status='revoked',key_hash=null,pair_hash=null,last_seen=null where ${stop ? 'runner_id' : 'id'}=$1 returning id,agent_id,project_id`,
          [target],
        )
        if (!bindings.rowCount) fail(404, 'NOT_FOUND')
        await c.db.query(
          `update au_jobs set status='revoked',error='STOP_REQUESTED' where binding_id=any($1::uuid[]) and status in ('leased','running')`,
          [bindings.rows.map((b) => b.id)],
        )
        for (const b of bindings.rows) await notify(c, null, b.project_id, b.agent_id, 'Runner binding revoked')
        await c.event(stop ? 'runner.stopped' : 'binding.revoked', null, { target, ...data, processStopped: null })
        return { id: target, status: stop ? 'stopped' : 'revoked', processStopped: null }
      },
      'admin',
    )
  add(
    'GET',
    '/dispatch',
    (c) =>
      list(
        c,
        `select ${jobFields} from au_jobs where project_id in(select id from projects) order by created_at desc limit 200`,
      ),
    'admin',
  )
  add(
    'POST',
    '/dispatch',
    async (c) => {
      const data = parse(z.object({ issueId: id, agentId: id, requirements: tags }), c.body)
      return enqueue(c, await c.issue(data.issueId, true), data.agentId, data.requirements, true)
    },
    'admin',
  )
}
