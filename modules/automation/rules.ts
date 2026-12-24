import { z } from 'zod'
import { automationAction } from '../../packages/contracts/index.ts'
import { lockRules, permitAction } from './permissions.ts'
import { fail, Fault, type Context, type Register } from '../../apps/api/core.ts'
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
  triggers,
} from './shared.ts'
import { enqueue } from './runners.ts'

const rule = z.strictObject({
  name: label,
  projectId: id,
  trigger: triggers,
  action: automationAction,
  targetId: id.optional(),
  value: z.string().trim().min(1).max(1000).optional(),
  condition: z
    .strictObject({ status: label.optional(), type: label.optional(), priority: label.optional() })
    .default({}),
})
const fields = 'id,creator_id,project_id,name,trigger,action,target_id,value,condition,enabled,version'
async function validateRule(c: Context, r: z.infer<typeof rule>) {
  await project(c, r.projectId)
  await permitAction(c, r.projectId, r.action)
  if (['notify', 'wake', 'assign', 'review'].includes(r.action)) {
    if (!r.targetId) fail(400, 'TARGET_REQUIRED')
    await member(c, r.targetId, r.action === 'wake')
  } else if (!r.value) fail(400, 'VALUE_REQUIRED')
  if (r.action === 'priority') parse(z.enum(['Urgent', 'High', 'Medium', 'Low', 'None']), r.value)
}
async function skipSuperseded(c: Context, saved: Record<string, unknown>) {
  await c.db.query(
    `update au_history set status='skipped',error='RULE_CHANGED' where status='pending' and rule_id=$1 and version<>$2`,
    [saved.id, saved.version],
  )
}
const revision = rule.omit({ projectId: true }).extend({ version: z.int().positive() })
const archive = z.strictObject({ version: z.int().positive(), reason: z.string().trim().min(1).max(512) })
export function revisions(add: Register) {
  for (const operation of ['revise', 'archive'] as const) {
    add(
      'POST',
      `/automations/:id/${operation}`,
      async (c) => {
        const input = operation === 'revise' ? parse(revision, c.body) : parse(archive, c.body)
        await lockRules(c)
        const before = row<{ id: string; projectId: string; version: number; name: string }>(
          (
            await c.db.query(
              `select ${fields} from au_rules where id=$1 and not archived and project_id in(select id from projects) for update`,
              [param(c)],
            )
          ).rows,
        )
        if (before.version !== input.version) fail(409, 'AUTOMATION_VERSION_CONFLICT')
        let saved: Record<string, unknown>
        if ('reason' in input) {
          saved = row(
            (
              await c.db.query(
                `update au_rules set archived=true,enabled=false,version=version+1 where id=$1 returning ${fields},archived`,
                [before.id],
              )
            ).rows,
          )
        } else {
          await validateRule(c, { ...input, projectId: before.projectId })
          await c.db.query('update au_history set rule_name=$2 where rule_id=$1 and rule_name is null', [
            before.id,
            before.name,
          ])
          saved = row(
            (
              await c.db.query(
                `update au_rules set name=$2,trigger=$3,action=$4,target_id=$5,value=$6,condition=$7,effective_at=clock_timestamp(),version=version+1 where id=$1 returning ${fields},archived`,
                [before.id, input.name, input.trigger, input.action, input.targetId, input.value, input.condition],
              )
            ).rows,
          )
        }
        await skipSuperseded(c, saved)
        await c.event(operation === 'revise' ? 'automation.revised' : 'automation.archived', null, {
          ruleId: before.id,
          projectId: before.projectId,
          version: saved.version,
          before,
          ...('reason' in input ? { reason: input.reason } : {}),
        })
        return saved
      },
      'admin',
    )
  }
}
function historyFields(c: Context, alias: string) {
  return c.workspace.botModel
    ? `${alias}.*`
    : 'workspace_id,id,rule_id,version,event_id,issue_id,initiator_id,root_id,chain,status,attempts,error,due,created_at'
        .split(',')
        .map((key) => `${alias}.${key}`)
        .join(',')
}
export function rules(add: Register) {
  add('GET', '/automations', (c) =>
    list(
      c,
      `select ${fields}${c.workspace.botModel ? ',archived' : ''} from au_rules where project_id in(select id from projects) order by id desc`,
    ),
  )
  add(
    'POST',
    '/automations',
    async (c) => {
      const r = parse(rule, c.body)
      await lockRules(c)
      await validateRule(c, r)
      const saved = row(
        (
          await c.db.query(
            `insert into au_rules(creator_id,project_id,name,trigger,action,target_id,value,condition) values($1,$2,$3,$4,$5,$6,$7,$8) returning ${fields}`,
            [c.actor.id, r.projectId, r.name, r.trigger, r.action, r.targetId, r.value, r.condition],
          )
        ).rows,
      )
      await c.event('automation.created', null, { ruleId: saved.id, projectId: r.projectId })
      return saved
    },
    'admin',
  )
  add(
    'PATCH',
    '/automations/:id',
    async (c) => {
      const enabled = parse(z.boolean(), c.body.enabled)
      await lockRules(c)
      const saved = row(
        (
          await c.db.query(
            `update au_rules set enabled=$2,version=version+1 where id=$1 and not archived and project_id in(select id from projects) returning ${fields}`,
            [param(c), enabled],
          )
        ).rows,
      )
      if (c.workspace.botModel) {
        if (enabled) await permitAction(c, String(saved.projectId), String(saved.action))
        await skipSuperseded(c, saved)
      }
      await c.event('automation.changed', null, {
        ruleId: saved.id,
        enabled,
        version: saved.version,
        projectId: saved.projectId,
      })
      return saved
    },
    'admin',
  )
  add('GET', '/automations/history', (c) =>
    list(
      c,
      `select ${historyFields(c, 'h')} from au_history h where issue_id in(select id from issues where ($1::uuid is null or project_id=$1)) order by id desc limit 200`,
      [parse(id.optional(), c.query.projectId)],
    ),
  )
  add(
    'POST',
    '/automations/history/:id/retry',
    async (c) => {
      await lockRules(c)
      if (c.workspace.botModel) {
        const rule = row<{ projectId: string; action: string }>(
          (
            await c.db.query(
              `select r.project_id,r.action from au_rules r join au_history h on h.rule_id=r.id join projects p on p.id=r.project_id where h.id=$1 and h.status='failed' and r.enabled and r.version=h.version`,
              [param(c)],
            )
          ).rows,
        )
        await permitAction(c, rule.projectId, rule.action)
      }
      const saved = row(
        (
          await c.db.query(
            `update au_history h set status='pending',due=now(),attempts=0,error=null from au_rules r where h.id=$1 and r.id=h.rule_id and h.status='failed' and r.enabled and r.version=h.version and r.project_id in(select id from projects) returning ${historyFields(c, 'h')}`,
            [param(c)],
          )
        ).rows,
      )
      await c.event('automation.retried', String(saved.issueId), { historyId: saved.id })
      return saved
    },
    'admin',
  )
  add('GET', '/automation/control', (c) =>
    list(
      c,
      'select project_id,paused,reason from au_controls where project_id is null or project_id in(select id from projects)',
    ),
  )
  add(
    'POST',
    '/automation/control',
    async (c) => {
      const data = parse(
        z.object({ paused: z.boolean(), reason: z.string().trim().min(1).max(512), projectId: id.optional() }),
        c.body,
      )
      await lockRules(c)
      if (data.projectId) await project(c, data.projectId)
      await c.db.query(
        `insert into au_controls(project_id,paused,reason) values($1,$2,$3) on conflict(workspace_id,project_id) do update set paused=excluded.paused,reason=excluded.reason`,
        [data.projectId, data.paused, data.reason],
      )
      if (data.paused)
        await c.db.query(
          `update au_jobs set status='revoked',error='AUTOMATION_PAUSED' where status in ('leased','running') and ($1::uuid is null or project_id=$1)`,
          [data.projectId],
        )
      await c.event(data.paused ? 'automation.paused' : 'automation.resumed', null, data)
      const admins = await c.db.query(
        `select actor_id from members where role='admin' and type='human' and status='active'`,
      )
      for (const a of admins.rows)
        await notify(
          c,
          null,
          data.projectId ?? null,
          a.actor_id,
          data.paused ? 'Automation paused' : 'Automation resumed',
        )
      return data
    },
    'admin',
  )
}

type Source = {
  id: string
  action: string
  actor_id: string
  issue_id: string
  created_at: Date
  data: Record<string, unknown>
  root_id: string
  chain: string[]
}
async function route(c: Context, e: Source, issue: Issue, action: string) {
  if (!enabled(issue)) return
  const args = [e.id, issue.id, e.actor_id, e.root_id, e.chain, issue.projectId, action]
  await c.db.query(
    `insert into au_history(event_id,issue_id,initiator_id,root_id,chain,rule_id,version,rule_name)
 select $1,$2,$3,$4,$5,r.id,r.version,r.name from au_rules r where r.enabled and r.project_id=$6 and r.trigger=$7 and coalesce(r.effective_at,r.created_at)<=(select created_at from events where id=$1) on conflict do nothing`,
    args,
  )
  const payload = { eventId: e.id, action, issueId: issue.id, projectId: issue.projectId, createdAt: e.created_at }
  await c.db.query(
    `insert into au_deliveries(hook_id,event_id,payload) select id,$1,$2 from au_hooks where enabled and direction='out' and project_id=$3 and $4=any(events) and created_at<=(select created_at from events where id::text=$1) on conflict do nothing`,
    [e.id, payload, issue.projectId, action],
  )
  if (
    !issue.assigneeId ||
    issue.assigneeId === e.actor_id ||
    ![
      'issue.assigned',
      'blocker.resolved',
      'decision.answered',
      'dependency.resolved',
      'children.completed',
      'run.lost',
    ].includes(action)
  )
    return
  if (action === 'issue.assigned' && e.data.assigneeId !== undefined && e.data.assigneeId !== issue.assigneeId) return
  const target = await c.db.query(
    `select 1 from members where actor_id=$1 and type='agent' and status='active' and role in ('member','admin')`,
    [issue.assigneeId],
  )
  if (!target.rowCount) return
  await c.db.query('savepoint wake')
  try {
    await enqueue(c, issue, issue.assigneeId, [])
  } catch (error) {
    await c.db.query('rollback to savepoint wake')
    if (!(error instanceof Fault)) throw error
    await c.event('wake.rejected', issue.id, { source: e.id, code: error.code })
  }
  await c.db.query('release savepoint wake')
}
const aliases: Record<string, string> = {
  'decision.resolved': 'decision.answered',
  'review.approved': 'review.completed',
  'review.changes': 'review.completed',
}
async function consume(c: Context, e: Source) {
  if (e.data.migrating || e.data.suppressed || e.action.startsWith('import.')) return
  const issue = await c.issue(e.issue_id)
  if (!enabled(issue)) return
  const action = aliases[e.action] ?? e.action
  if (triggers.safeParse(action).success) await route(c, e, issue, action)
  if (action === 'issue.transitioned' && issue.status === 'Done' && e.data.status === 'Done') {
    const released = await c.db.query(`select id from issues where blocked_by @> array[$1::uuid]`, [issue.id])
    for (const item of released.rows) {
      const dependent = await c.issue(item.id)
      if (dependent.ready) await route(c, e, dependent, 'dependency.resolved')
    }
    if (
      issue.parentId &&
      !(await c.db.query(`select 1 from issues where parent_id=$1 and status<>'Done'`, [issue.parentId])).rowCount
    )
      await route(c, e, await c.issue(issue.parentId), 'children.completed')
  }
  if (['record.handoff', 'record.comment', 'record.submission'].includes(action)) {
    const result = await c.db.query('select data from records where issue_id=$1 and id::text=$2', [
      issue.id,
      e.data.recordId,
    ])
    const data = result.rows[0]?.data
    if (!data) return
    const ids = action === 'record.comment' ? data.mentions : [data.toId ?? data.reviewerId]
    if (Array.isArray(ids))
      for (const target of new Set(ids.filter((v) => id.safeParse(v).success).slice(0, 20))) {
        if (
          target !== e.actor_id &&
          !(
            await c.db.query(`select from project_roles where actor_id=$1 and project_id=$2 and role='none'`, [
              target,
              issue.projectId,
            ])
          ).rowCount
        )
          await c.event(c.workspace.botModel ? 'bot.wake' : 'agent.wake', issue.id, {
            toId: target,
            source: e.id,
            reason: action,
          })
      }
  }
}
export async function collect(c: Context) {
  // Receipts, not a high water mark: a lower sequence may still be uncommitted.
  const events = await c.db.query<Source>(
    `select e.*,coalesce(a.root_id,e.id) root_id,coalesce(a.chain,'{}') chain from events e join issues i on i.id=e.issue_id left join au_causes a on a.event_id=e.id
 where not exists(select from project_roles p where p.actor_id=e.actor_id and p.project_id=i.project_id and p.role='none') and e.action=any($1::text[]) and not exists(select from au_seen s where s.event_id=e.id) and ${active('i.project_id')}
 order by e.seq limit 100`,
    [[...triggers.options, ...Object.keys(aliases), 'record.handoff', 'record.comment']],
  )
  for (const e of events.rows) {
    if ((await c.db.query('insert into au_seen(event_id) values($1) on conflict do nothing', [e.id])).rowCount)
      await consume(c, e)
  }
}
type Pending = {
  id: string
  rule_id: string
  creator_id: string
  project_id: string
  issue_id: string
  action: string
  value: string
  target_id: string | null
  condition: Record<string, string>
  root_id: string
  chain: string[]
  attempts: number
  version: number
  initiator_id: string
  event_id: string
}
async function act(c: Context, r: Pending) {
  await authorized(c, c.actor.id, r.project_id, false)
  await authorized(c, r.creator_id, r.project_id, true)
  const issue = await c.issue(r.issue_id, true)
  if (!enabled(issue)) return 'skipped'
  if (issue.projectId !== r.project_id) fail(403, 'PROJECT_MISMATCH')
  if (!Object.entries(r.condition).every(([k, v]) => issue[k as keyof Issue] === v)) return 'skipped'
  await permitAction(c, r.project_id, r.action)
  const target = r.target_id
  if (target) {
    if (c.workspace.botModel) await member(c, target, r.action === 'wake')
    await authorized(c, target, r.project_id, false)
  }
  switch (r.action) {
    case 'notify':
    case 'review': {
      if (!target) fail(400, 'TARGET_REQUIRED')
      if (r.action === 'review') {
        const sub = (
          await c.db.query(
            `select id,actor_id from records where issue_id=$1 and kind='submission' and data->>'status'='open' and data->>'revision'=$2 order by id desc limit 1`,
            [issue.id, String(issue.revision)],
          )
        ).rows[0]
        if (!sub || sub.actor_id === target) fail(409, 'REVIEW_UNAVAILABLE')
        await c.record(
          'notification',
          {
            toId: target,
            recordId: sub.id,
            kind: 'submission',
            status: 'open',
            read: false,
            title: `Review ${issue.key}`,
          },
          issue.id,
          issue.projectId,
        )
        await c.event(c.workspace.botModel ? 'bot.wake' : 'agent.wake', issue.id, {
          toId: target,
          reason: 'review',
          submissionId: sub.id,
        })
      } else await notify(c, issue.id, issue.projectId, target, r.value ?? issue.key)
      break
    }
    case 'wake':
      if (!target) fail(400, 'TARGET_REQUIRED')
      if (!c.workspace.botModel && target === issue.assigneeId) await enqueue(c, issue, target, [])
      else {
        await member(c, target, true)
        await notify(c, issue.id, issue.projectId, target, `Wake: ${issue.key}`)
        await c.event(c.workspace.botModel ? 'bot.wake' : 'agent.wake', issue.id, { toId: target })
      }
      break
    case 'comment':
      await c.record('comment', { body: r.value }, issue.id, issue.projectId)
      break
    case 'assign':
      if (issue.assigneeId !== target) await c.update(issue.id, { assigneeId: target })
      break
    case 'title':
    case 'priority':
    case 'transition': {
      const field = r.action === 'transition' ? 'status' : r.action
      if (issue[field] !== r.value) await c.update(issue.id, { [field]: r.value })
      break
    }
    default:
      fail(400, 'ACTION_DENIED')
  }
  return 'succeeded'
}
export async function execute(c: Context) {
  const pending =
    await c.db.query<Pending>(`select h.*,r.creator_id,r.project_id,r.action,r.target_id,r.value,r.condition from au_history h join au_rules r on r.id=h.rule_id
 where h.status='pending' and h.due<=now() and r.enabled and r.version=h.version and ${active('r.project_id')} order by h.due,h.id limit 25 for update of h,r skip locked`)
  for (const r of pending.rows) {
    let status: string,
      code: string | null = null
    await c.db.query('savepoint rule_action')
    try {
      const recent = await c.db.query(
        `select 1 from au_history where rule_id=$1 and created_at>now()-interval '1 minute' and attempts>0 offset 59 limit 1`,
        [r.rule_id],
      )
      if (r.chain.includes(r.rule_id) || r.chain.length >= 8 || recent.rowCount) fail(409, 'AUTOMATION_LOOP_LIMIT')
      const start = (await c.db.query('select coalesce(max(seq),0) as seq from events')).rows[0].seq
      status = await act(c, r)
      await c.db.query(
        `insert into au_causes(event_id,chain,root_id) select id,$1,$2 from events where seq>$3 and actor_id=$4 on conflict do nothing`,
        [[...r.chain, r.rule_id], r.root_id, start, c.actor.id],
      )
    } catch (error) {
      await c.db.query('rollback to savepoint rule_action')
      code = error instanceof Fault ? error.code : 'ACTION_FAILED'
      status =
        code === 'AUTOMATION_LOOP_LIMIT' || code === 'AUTOMATION_ACTION_DENIED' || r.attempts >= 2
          ? 'failed'
          : 'pending'
      if (code === 'AUTOMATION_LOOP_LIMIT')
        await c.db.query('update au_rules set enabled=false where id=$1', [r.rule_id])
      if (status === 'failed') await notify(c, null, r.project_id, r.creator_id, `Automation ${r.rule_id}: ${code}`)
    }
    await c.db.query('release savepoint rule_action')
    await c.db.query(
      `update au_history set status=$2,attempts=attempts+1,error=$3,actor_id=$4,due=now()+interval '5 seconds'*(attempts+1) where id=$1`,
      [r.id, status, code, c.workspace.botModel ? c.actor.id : null],
    )
    await c.event('automation.attempt', null, {
      projectId: r.project_id,
      historyId: r.id,
      ruleId: r.rule_id,
      version: r.version,
      creatorId: r.creator_id,
      initiatorId: r.initiator_id,
      source: r.event_id,
      root: r.root_id,
      status,
      code,
    })
  }
}
