import { z } from 'zod'
import { type Context, Fault, fail, type Register } from '../../apps/api/core.ts'
import type { Issue, RecordItem, Run } from '../../packages/contracts/index.ts'
import { type CheckHistory, executionCheck, independentCheck } from '../../packages/operations/evidence.ts'
import { parseContent, saveContent } from '../content/index.ts'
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
import { type Criterion, hasCodeArtifact, independentAttempt, submittedChecks } from './evidence.ts'

const delivery = z.object({
  summary: text,
  content: z.unknown().optional(),
  revision: z.int().positive().optional(),
  artifacts: references.default([]),
  evidence: references.default([]),
  checks: z.array(executionCheck).max(100).default([]),
  reviewerId: uuid.optional(),
  limitations: text.optional(),
})
const verification = z.object({
  index: z.int().nonnegative(),
  result: z.enum(['pending', 'passed', 'failed', 'waived']),
  check: independentCheck.optional(),
  evidence: references.optional(),
  reason: text.optional(),
})
const review = z.object({
  decision: z.enum(['approve', 'changes']),
  complete: z.boolean().optional(),
  comment: text.optional(),
  verification: z.array(verification).max(500).default([]),
})

export async function advanceWorkflow(c: Context, issue: Issue, status: 'In Progress' | 'In Review') {
  if (c.migrating) return
  try {
    return await c.update(issue.id, { status, version: issue.version })
  } catch (error) {
    if (error instanceof Fault && ['UNKNOWN_STATUS', 'INVALID_TRANSITION', 'TRANSITION_FORBIDDEN'].includes(error.code))
      return
    throw error
  }
}

export async function submit(c: Context, issue: Issue, run: Run) {
  const bot = c.workspace.botModel && c.actor.type === 'bot'
  if (
    bot &&
    (
      await c.db.query(
        `select from runs where issue_id=$1 and data->>'primaryId'=$2 and (status in ('running','suspended') or (status='succeeded' and data->>'reconciliationId' is null))`,
        [issue.id, run.id],
      )
    ).rowCount
  )
    fail(409, 'HELPER_UNRESOLVED')
  const { content, checks, ...input } = parse(delivery, c.body)
  const document = content === undefined ? undefined : parseContent(content)
  if ((input.revision ?? run.revision) !== issue.revision)
    fail(409, 'REVISION_CHANGED', 'Read the current context and acknowledge its revision', {
      revision: issue.revision,
      startedAtRevision: run.revision,
    })
  const previous = await c.db.query(
    `select id,data,actor_id from records where workspace_id=$1 and issue_id=$2 and kind='submission' order by id desc limit 1`,
    [c.workspace.id, issue.id],
  )
  const prior = previous.rows[0]
  if (
    bot &&
    prior?.actor_id === c.actor.id &&
    prior.data.status === 'changes' &&
    prior.data.revision === issue.revision &&
    prior.data.reviewerId
  ) {
    if (input.reviewerId && input.reviewerId !== prior.data.reviewerId) fail(409, 'REVIEWER_CHANGED')
    input.reviewerId = prior.data.reviewerId
  }
  if (input.reviewerId) {
    if (input.reviewerId === c.actor.id) fail(403, 'SELF_REVIEW')
    await recipient(c, issue, input.reviewerId)
  }
  const criteria = issue.criteria.map((criterion, index) => ({ index, criterion, result: 'pending' }))
  const measurements = submittedChecks(run, input.artifacts, checks, criteria)
  if (prior?.data.status === 'open') {
    await changeRecord(c, prior, { status: 'superseded' })
    await completeTask(c, { ...prior, issueId: issue.id })
  }
  const version = (prior?.data.version ?? 0) + 1
  const artifactIds: string[] = []
  for (const reference of new Set(input.artifacts)) {
    const artifact = await c.record(
      'artifact',
      { reference, version, runId: run.id, revision: issue.revision },
      issue.id,
    )
    artifactIds.push(artifact.id)
  }
  const submission = await c.record(
    'submission',
    {
      ...input,
      ...measurements,
      version,
      previousId: prior?.id,
      runId: run.id,
      startedAtRevision: run.revision,
      revision: issue.revision,
      artifactIds,
      criteria,
      status: 'open',
      verified: criteria.length === 0,
      toId: input.reviewerId,
    },
    issue.id,
  )
  if (document) await saveContent(c, { recordId: submission.id }, document)
  if (input.reviewerId) await notify(c, issue, input.reviewerId, 'review', submission)
  if (bot && (issue.status === 'To Do' || issue.status === 'In Progress')) await advanceWorkflow(c, issue, 'In Review')
  return submission
}
async function grant(c: Context, issue: Issue) {
  const row = (
    await c.db.query(
      `select id from records where workspace_id=$1 and issue_id=$2 and actor_id=$3 and kind='approval'
    and data->>'status'='approved' and data->>'permission'='waive' and data->>'revision'=$4
    and (data->>'startsAt')::timestamptz<=clock_timestamp() and (data->>'expiresAt')::timestamptz>clock_timestamp()
    order by id desc limit 1`,
      [c.workspace.id, issue.id, c.actor.id, String(issue.revision)],
    )
  ).rows[0]
  if (!row) fail(403, 'WAIVER_FORBIDDEN')
  return row.id
}
async function assess(c: Context, reviewing: boolean) {
  const { issue, record } = await lockedRecord(c, ['submission'])
  const m = await member(c)
  const author = c.workspace.botModel
    ? ((
        await c.db.query('select bot_id from legacy_identity_map where workspace_id=tenant() and legacy_actor_id=$1', [
          record.actorId,
        ])
      ).rows[0]?.bot_id ?? record.actorId)
    : record.actorId
  if (record.actorId === c.actor.id || author === c.actor.id) fail(403, 'SELF_REVIEW')
  if (record.data.reviewerId && record.data.reviewerId !== c.actor.id) fail(403, 'NOT_REVIEWER')
  const input = reviewing ? parse(review, c.body) : null
  if (
    terminal(issue) ||
    (record.data.revision !== issue.revision && (input?.decision !== 'changes' || input.verification.length))
  )
    fail(409, 'REVISION_CHANGED')
  const newer = await c.db.query(
    `select 1 from records where workspace_id=$1 and issue_id=$2 and kind='submission' and id>$3 limit 1`,
    [c.workspace.id, issue.id, record.id],
  )
  if (newer.rowCount || !(record.data.status === 'open' || (!reviewing && record.data.status === 'approved')))
    fail(409, 'STALE_SUBMISSION')
  const botDelivery =
    c.workspace.botModel &&
    input &&
    (await c.db.query(`select 1 from bots where actor_id=$1 and kind='ordinary'`, [author])).rowCount === 1
  const reviewStage =
    botDelivery &&
    issue.status === 'In Review' &&
    issue.assigneeId === author &&
    issue.assignment === 'accepted' &&
    record.data.revision === issue.revision &&
    !c.migrating
  if (input?.complete) {
    if (input.decision !== 'approve') fail(400, 'INVALID_INPUT')
    if (!reviewStage) fail(409, 'NOT_IN_REVIEW')
    if (
      (await c.db.query(`select from runs where issue_id=$1 and status in ('running','suspended')`, [issue.id]))
        .rowCount
    )
      fail(409, 'RUN_ACTIVE')
  }
  if (botDelivery && input?.decision === 'changes' && !input.comment) fail(400, 'REVIEW_COMMENT_REQUIRED')
  const checks = input?.verification ?? [parse(verification, c.body)]
  const basis = { submissionId: record.id, revision: record.data.revision, version: record.data.version }
  const criteria = record.data.criteria as Criterion[]
  const history = record.data.checkHistory as CheckHistory | undefined
  // Pre-evidence code records lack a restore binding. Require a fresh submission, not a manual pass.
  if (!history && hasCodeArtifact((record.data.artifacts ?? []) as string[]) && (checks.length || input?.complete))
    fail(400, 'CHECK_REQUIRED')
  const seen = new Set<number>()
  let result: RecordItem | undefined
  for (const { check: measurement, ...check } of checks) {
    const criterion = criteria[check.index]
    if (!criterion || seen.has(check.index)) fail(400, 'INVALID_CRITERION')
    seen.add(check.index)
    if (measurement) {
      if (!history || measurement.index !== check.index) fail(400, 'INVALID_CHECK')
      if (record.data.reviewerId !== c.actor.id && !isAdmin(c, m)) fail(403, 'NOT_REVIEWER')
      const attempt = await independentAttempt(c, record, measurement)
      history.push(attempt)
      check.result = attempt.outcome
      check.evidence = [attempt.report]
    } else if (history) fail(400, 'CHECK_REQUIRED')
    const grantId = check.result === 'waived' && !isAdmin(c, m) ? await grant(c, issue) : undefined
    if (check.result === 'waived' && !check.reason) fail(400, 'REASON_REQUIRED')
    const evidence = check.evidence?.length
      ? check.evidence
      : [...(record.data.evidence as string[]), ...(record.data.artifacts as string[])]
    if (check.result === 'passed' && !evidence.length) fail(400, 'EVIDENCE_REQUIRED')
    result = await c.record(
      'verification',
      {
        ...basis,
        ...check,
        check: measurement,
        grantId,
        evidence,
        criterion: criterion.criterion,
        verifierId: c.actor.id,
      },
      issue.id,
    )
    criterion.result = check.result
    criterion.verificationId = result.id
  }
  const verified = criteria.every((item) => ['passed', 'waived'].includes(item.result))
  if (input?.complete && history && !verified) fail(409, 'REVIEW_REQUIRED')
  const assessment = { criteria, verified, checkHistory: history }
  if (input) {
    result = await c.record(
      'review',
      { ...basis, decision: input.decision, comment: input.comment, criteria, verified },
      issue.id,
    )
    const status = input.decision === 'approve' ? 'approved' : 'changes'
    await changeRecord(c, record, {
      ...assessment,
      status,
      reviewId: result.id,
      decision: input.decision,
    })
    await completeTask(c, record)
    if (input.complete) await c.update(issue.id, { status: 'Done', version: issue.version })
    const returned =
      reviewStage && input.decision === 'changes' ? await advanceWorkflow(c, issue, 'In Progress') : undefined
    await c.event('review.completed', issue.id, {
      ...basis,
      reviewId: result.id,
      decision: input.decision,
      ...(returned && { rework: { botId: author, issueVersion: returned.version } }),
    })
    await notify(c, issue, author, `review.${status}`)
  } else await changeRecord(c, record, assessment)
  return result
}
export function reviews(add: Register) {
  add('POST', '/submissions/:id/review', (c) => assess(c, true))
  add('POST', '/submissions/:id/verify', (c) => assess(c, false))
}
