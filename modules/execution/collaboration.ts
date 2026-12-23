import { z } from 'zod'
import { fail, type Context, type Register } from '../../apps/api/core.ts'
import type { Issue, RecordItem } from '../../packages/contracts/index.ts'
import {
  changeRecord,
  completeTask,
  isAdmin,
  lockedRecord,
  member,
  notify,
  parse,
  recipient,
  references,
  terminal,
  text,
  uuid,
} from './common.ts'
import { assign, eligible } from './responsibility.ts'

const requests = {
  blocker: z.object({ reason: text, toId: uuid.optional() }),
  decision: z.object({
    question: text,
    toId: uuid.optional(),
    blocking: z.boolean().default(true),
    options: references.optional(),
  }),
  handoff: z.object({
    toId: uuid,
    summary: text,
    remaining: text.optional(),
    artifacts: references.optional(),
  }),
  approval: z.object({
    toId: uuid.optional(),
    permission: z.literal('waive'),
    reason: text,
    minutes: z.int().min(1).max(1440).default(60),
  }),
}
async function open(c: Context, kind: keyof typeof requests) {
  const issue = await c.issue(parse(z.string().min(1), c.params.ref), true)
  await member(c)
  if (terminal(issue)) fail(409, 'ISSUE_CLOSED')
  const input = parse(requests[kind], c.body)
  if (input.toId) {
    const target = await recipient(c, issue, input.toId)
    if (kind === 'approval' && (target.role !== 'admin' || input.toId === c.actor.id)) fail(403, 'INVALID_APPROVER')
    if (kind === 'handoff') {
      if (issue.assigneeId !== c.actor.id || issue.assignment !== 'accepted' || input.toId === c.actor.id)
        fail(403, 'INVALID_HANDOFF')
      eligible(target, issue)
      const pending = await c.db.query(
        `select id,data from records where issue_id=$1 and kind='handoff' and data->>'status'='open'`,
        [issue.id],
      )
      for (const row of pending.rows) {
        if (row.data.version === issue.version) fail(409, 'HANDOFF_PENDING')
        await changeRecord(c, row, { status: 'superseded' })
        await completeTask(c, { id: row.id, issueId: issue.id })
      }
    }
  }
  const task = await c.record(
    kind,
    {
      ...input,
      status: 'open',
      revision: issue.revision,
      version: issue.version,
      blocking: kind === 'blocker' || ('blocking' in input && input.blocking),
    },
    issue.id,
  )
  if (input.toId) await notify(c, issue, input.toId, kind, task)
  else if (kind === 'approval' || kind === 'decision') {
    const { rows } = await c.db.query(
      `select actor_id from members where workspace_id=$1 and role='admin' and status='active'
      and actor_id<>$2 and actor_id<>(select system_id from spaces where id=$1)
      and not exists(select from project_roles p where p.actor_id=members.actor_id and p.project_id=$3 and p.role='none')`,
      [c.workspace.id, c.actor.id, issue.projectId],
    )
    for (const row of rows) await notify(c, issue, row.actor_id, kind, task)
  }
  return task
}
async function resolved(c: Context, issue: Issue, record: RecordItem, patch: Record<string, unknown>, action: string) {
  const result = await changeRecord(c, record, {
    ...patch,
    resolvedBy: c.actor.id,
    resolvedAt: new Date().toISOString(),
  })
  await completeTask(c, record)
  await c.event(action, issue.id, { recordId: record.id, status: patch.status })
  if (c.actor.id !== record.actorId) await notify(c, issue, record.actorId, action)
  return result
}
async function resolve(c: Context) {
  const { issue, record } = await lockedRecord(c, Object.keys(requests))
  const { kind, data } = record
  const m = await member(c)
  const admin = isAdmin(c, m)
  if (data.status !== 'open') fail(409, 'ALREADY_RESOLVED')
  if (data.toId && data.toId !== c.actor.id) fail(403, 'NOT_RECIPIENT')
  const { answer, accept } = parse(z.object({ answer: text.optional(), accept: z.boolean().optional() }), c.body)
  if (kind === 'handoff' || kind === 'approval') {
    if (accept === undefined) fail(400, 'ACCEPT_REQUIRED')
    if (c.actor.id === record.actorId) fail(403, 'SELF_APPROVAL')
    if (kind === 'handoff') {
      if (data.toId !== c.actor.id) fail(403, 'NOT_RECIPIENT')
      if (accept) {
        if (issue.assigneeId !== record.actorId || issue.assignment !== 'accepted' || issue.version !== data.version)
          fail(409, 'STALE_HANDOFF')
        eligible(m, issue)
        await assign(c, issue, c.actor.id, 'handoff')
      }
      return resolved(
        c,
        issue,
        record,
        { status: accept ? 'accepted' : 'declined', answer },
        `handoff.${accept ? 'accepted' : 'declined'}`,
      )
    }
    if (!admin) fail(403, 'ADMIN_REQUIRED')
    if (accept) {
      if (terminal(issue) || issue.revision !== data.revision) fail(409, 'STALE_APPROVAL')
      await recipient(c, issue, record.actorId)
    }
    const times = accept
      ? (
          await c.db.query(
            `select clock_timestamp() as "startsAt",clock_timestamp()+make_interval(mins=>$1) as "expiresAt"`,
            [data.minutes],
          )
        ).rows[0]
      : {}
    return resolved(
      c,
      issue,
      record,
      { status: accept ? 'approved' : 'declined', ...times, answer },
      `approval.${accept ? 'approved' : 'declined'}`,
    )
  }
  if (!data.toId && !admin && record.actorId !== c.actor.id && issue.assigneeId !== c.actor.id)
    fail(403, 'NOT_RECIPIENT')
  if (kind === 'decision' && !answer) fail(400, 'ANSWER_REQUIRED')
  return resolved(
    c,
    issue,
    record,
    { status: 'resolved', answer },
    kind === 'decision' ? 'decision.answered' : 'blocker.resolved',
  )
}
export function collaboration(add: Register) {
  for (const kind of Object.keys(requests) as (keyof typeof requests)[])
    add('POST', `/issues/:ref/${kind}s`, (c) => open(c, kind))
  add('POST', '/records/:id/resolve', resolve)
  add('POST', '/records/:id/revoke', async (c) => {
    const { issue, record } = await lockedRecord(c, ['approval'])
    if (!isAdmin(c, await member(c))) fail(403, 'ADMIN_REQUIRED')
    if (record.data.status !== 'approved') fail(409, 'NOT_GRANTED')
    const result = await changeRecord(c, record, {
      status: 'revoked',
      revokedBy: c.actor.id,
      revokedAt: new Date().toISOString(),
    })
    await c.event('approval.revoked', issue.id, { recordId: record.id })
    await notify(c, issue, record.actorId, 'approval.revoked')
    return result
  })
}
