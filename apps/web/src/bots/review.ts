import { z } from 'zod'
import { type Actor, ClientError, type Issue, type RecordItem } from '../../../../packages/sdk/index.ts'
import { split, type useText } from '../ui.tsx'

const criterion = z.object({
  index: z.int().nonnegative(),
  criterion: z.string(),
  result: z.enum(['pending', 'passed', 'failed', 'waived']),
  verificationId: z.string().optional(),
})
const criteria = z.array(criterion)
type Check = z.infer<typeof criterion>
export type BotResult = {
  submission: RecordItem
  review?: RecordItem
  checks: (Check & { evidence: string[] })[]
  mode: 'closed' | 'stale' | 'review' | 'review-and-complete' | 'rework'
}

function reviewMode(issue: Issue, { data, actorId }: RecordItem, latest: number): BotResult['mode'] {
  if (issue.status === 'Done' || issue.status === 'Canceled') return 'closed'
  if (data.version !== latest || data.revision !== issue.revision) return 'stale'
  const assigned = actorId === issue.assigneeId && issue.assignment === 'accepted'
  if (assigned && issue.status === 'In Progress' && data.status === 'changes') return 'rework'
  if (data.status !== 'open') return 'closed'
  return assigned && issue.status === 'In Review' ? 'review-and-complete' : 'review'
}

export function botResults(issue: Issue, records: RecordItem[], authors: Map<string, Actor>) {
  const results = new Map<string, BotResult>()
  const execution: RecordItem[] = []
  const submissions = records.filter((r) => r.issueId === issue.id && r.kind === 'submission')
  const latest = Math.max(...submissions.map((r) => Number(r.data.version)))
  for (const submission of submissions) {
    if (authors.get(submission.actorId)?.type !== 'bot') continue
    const checks = criteria.safeParse(submission.data.criteria)
    results.set(submission.id, {
      submission,
      checks: checks.success ? checks.data.map((check) => ({ ...check, evidence: [] })) : [],
      mode: reviewMode(issue, submission, latest),
    })
  }
  for (const r of records) {
    if (results.has(r.id)) continue
    const result = r.issueId === issue.id && results.get(String(r.data.submissionId))
    if (result && r.kind === 'review' && (!result.submission.data.reviewId || result.submission.data.reviewId === r.id))
      result.review = r
    else if (result && r.kind === 'verification') {
      const check = result.checks.find((check) => check.verificationId === r.id)
      if (check && Array.isArray(r.data.evidence)) check.evidence = r.data.evidence.filter((e) => typeof e === 'string')
    } else execution.push(r)
  }
  const rework = [...results.values()].some(
    ({ mode, review }) => mode === 'rework' && review?.data.decision === 'changes',
  )
  return { results, execution, rework }
}

export function canReview(actor: Actor, submission: RecordItem) {
  const reviewer = submission.data.reviewerId ?? submission.data.toId
  return actor.role !== 'viewer' && actor.id !== submission.actorId && (!reviewer || reviewer === actor.id)
}

export type ReviewAction = 'approve' | 'complete' | 'changes'
export function reviewBody(action: ReviewAction, comment: string, checks: Check[], fields: FormData) {
  if (action === 'changes' && !comment.trim()) return
  const verification = checks.flatMap(({ index, result: saved }) => {
    const result = String(fields.get(`result-${index}`) ?? '')
    const evidence = split(String(fields.get(`evidence-${index}`) ?? ''))
    if (!result || result === 'waived' || (result === saved && !evidence.length)) return []
    return [{ index, result, ...(evidence.length && { evidence }) }]
  })
  return {
    decision: action === 'changes' ? 'changes' : 'approve',
    ...(action === 'complete' && { complete: true }),
    ...(comment.trim() && { comment: comment.trim() }),
    ...(verification.length && { verification }),
  }
}

export function reviewError(error: unknown, t: ReturnType<typeof useText>) {
  const messages: Record<string, [string, string]> = {
    RUN_ACTIVE: ['上次执行尚未结束，请稍后重试。', 'The previous run is still active. Try again shortly.'],
    NOT_IN_REVIEW: [
      '评审阶段或负责人已变更，请刷新后核对。',
      'The stage or assignee changed. Refresh and check the issue.',
    ],
    REVIEW_COMMENT_REQUIRED: ['请说明需要修改的具体内容。', 'Describe what needs to change.'],
    BLOCKED: [
      '仍有阻塞或待决事项。请先解决，或选择「仅批准」。',
      'Resolve open blockers or decisions, or choose Approve only.',
    ],
    CHILDREN_OPEN: ['请先完成子项，或选择「仅批准」。', 'Finish open child issues or choose Approve only.'],
    DEPENDENCY_BLOCKED: ['请先完成前置依赖，或选择「仅批准」。', 'Finish dependencies or choose Approve only.'],
    MISSING_REQUIRED_FIELD: ['请先填写工作项必填字段。', 'Fill in the required issue fields first.'],
    REVIEW_REQUIRED: [
      '请逐项核实验收标准，全部通过或获豁免后才能完成。',
      'All criteria must pass or be waived before completion.',
    ],
    EVIDENCE_REQUIRED: ['请为通过的验收标准提供证据。', 'Provide evidence for each passing check.'],
    STALE_SUBMISSION: [
      '此版本已处理或被取代，请查看最新提交。',
      'Already reviewed or superseded. Check the latest submission.',
    ],
    REVISION_CHANGED: ['工作说明已变更，请查看最新提交。', 'The issue changed. Check the latest submission.'],
  }
  const message = error instanceof ClientError && messages[error.code]
  return message ? t(...message) : error
}
