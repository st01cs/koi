import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { type Actor, Client, ClientError, type Issue, type RecordItem } from '../../../../packages/sdk/index.ts'
import { IssueActivity } from '../Detail.tsx'
import { defaults } from '../model.ts'
import { Current, type Lang, Language } from '../ui.tsx'
import { reviewBody, reviewError } from './review.ts'

const reviewer: Actor = { id: 'human', type: 'human', name: 'Lin', role: 'member', capabilities: [], status: 'active' }
const bot: Actor = { ...reviewer, type: 'bot', id: 'bot', name: 'Atlas' }
const project = { id: 'alpha', key: 'A', name: 'Alpha', statuses: [], transitions: {} }
const issue: Issue = {
  id: 'issue',
  key: 'A-1',
  title: 'Review',
  projectId: project.id,
  description: '',
  type: 'Task',
  priority: 'Medium',
  status: 'In Review',
  assignment: 'accepted',
  assigneeId: bot.id,
  revision: 3,
  version: 5,
  ready: true,
  criteria: ['Compare totals'],
  parentId: null,
  blockedBy: [],
  labels: [],
  sprintId: null,
  rank: 1,
  fields: {},
  createdAt: '',
  updatedAt: '',
}
const check = { index: 0, criterion: 'Compare totals', result: 'pending' } as const
const submission: RecordItem = {
  id: 'v2',
  issueId: issue.id,
  actorId: bot.id,
  kind: 'submission',
  createdAt: '2026-03-02',
  updatedAt: '',
  data: {
    version: 2,
    revision: 3,
    status: 'open',
    summary: 'Updated counts',
    criteria: [check],
    evidence: ['check.txt'],
    artifacts: ['mapping.csv'],
  },
}
const first = {
  ...submission,
  id: 'v1',
  createdAt: '2026-03-01',
  data: { ...submission.data, version: 1, status: 'changes', reviewId: 'r1', summary: 'First counts' },
}
const request = {
  ...first,
  kind: 'review',
  actorId: reviewer.id,
  id: 'r1',
  data: { submissionId: first.id, version: 1, revision: 3, decision: 'changes', comment: 'Include archived rows.' },
}
const noop = () => {}
function render(
  records: RecordItem[],
  {
    actor = reviewer,
    version = 'v2',
    lang = 'en',
    changes = {},
  }: { actor?: Actor; version?: 'v1' | 'v2'; lang?: Lang; changes?: Partial<Issue> } = {},
) {
  const cache = new QueryClient()
  cache.setQueryData(['local', '/issues/issue/assignment-status', bot.id, issue.version], {
    status: 'waiting',
    reason: 'REWORK_UNSUPPORTED',
    botId: bot.id,
  })
  const scope = {
    actor,
    actors: [reviewer, bot],
    client: new Client({ workspace: 'local', version }),
    project,
    loc: { ...defaults, record: submission.id },
    issues: [],
    sprints: [],
    go: noop,
    refresh: noop,
    create: noop,
    openIssue: noop,
    notify: noop,
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={cache}>
      <Language.Provider value={lang}>
        <Current.Provider value={scope}>
          <IssueActivity records={records} runs={[]} issue={{ ...issue, ...changes }} />
        </Current.Provider>
      </Language.Provider>
    </QueryClientProvider>,
  )
}

it('keeps verification attempts with the tested version and identifies self-reported results', () => {
  const digest = 'a'.repeat(64)
  const attempt = {
    index: 0,
    command: 'test',
    environment: 'isolated',
    startedAt: '2026-03-01T10:00:00Z',
    finishedAt: '2026-03-01T10:00:01Z',
    beforeDigest: digest,
    afterDigest: digest,
    exitCode: 1,
    result: 'passed',
    report: 'sha256:' + 'b'.repeat(64),
    untested: ['browser'],
    source: 'executor',
    actorId: '00000000-0000-4000-8000-000000000001',
    outcome: 'failed',
    reason: 'exit',
  }
  const old = { ...first, data: { ...first.data, codeDigest: digest, runId: 'run-1', checkHistory: [attempt] } }
  const next = {
    ...submission,
    data: { ...submission.data, codeDigest: 'c'.repeat(64), runId: 'run-2', checkHistory: [] },
  }
  const html = render([next, old])
  const [previous, current] = html.split('data-testid="check-history-v2"')
  expect(previous).toContain('Historical version')
  expect(previous).toContain('Failed · Nonzero exit')
  expect(previous).toContain('browser')
  expect(previous).toContain(attempt.report)
  expect(current).toContain('Unverified')
  expect(current).not.toContain(attempt.report)
  expect(current).not.toContain('value="passed"')
})

it('keeps the pending link, reply and review together, without a second JSON form', () => {
  const html = render([submission, request, first], { lang: 'zh' })
  expect(html).toContain('thread-result-v2')
  expect(html).toContain('record-v2')
  expect(html).toContain('回复')
  expect(html).toContain('证据与成果物')
  expect(html).not.toContain('<pre>')
  for (const id of ['comment-v2', 'check-v2-0', 'evidence-v2-0', 'complete-v2', 'approve-v2', 'changes-v2']) {
    expect(html.match(new RegExp(`data-testid="review-${id}"`, 'g'))).toHaveLength(1)
  }
  expect(html).toMatch(/<button type="button"[^>]*review-changes-v2[^>]*disabled/)
  expect(html).toContain('评审通过并完成')
  expect(html).toContain('仅批准')
  expect(html).toMatch(/value="pending" selected/)
  expect(html).not.toContain('review-comment-v1')
  expect(render([submission])).toContain('Approve and complete')
})

it('restores decisions, reviewers, comments and evidence on the right version, not as comments or replies', () => {
  const approved = {
    ...submission,
    data: {
      ...submission.data,
      status: 'approved',
      reviewId: 'r2',
      criteria: [{ ...check, result: 'passed', verificationId: 'proof' }],
    },
  }
  const approval = {
    ...request,
    id: 'r2',
    data: { submissionId: submission.id, version: 2, decision: 'approve', comment: 'Totals match.' },
  }
  const proof = {
    ...request,
    kind: 'verification',
    id: 'proof',
    data: { submissionId: submission.id, evidence: ['totals.txt'] },
  }
  const reply = {
    ...request,
    kind: 'comment',
    id: 'reply',
    createdAt: '2026-03-03',
    data: { replyTo: submission.id, body: 'Received.' },
  }
  const html = render([approval, first, reply, proof, request, approved], { changes: { status: 'Done' } })
  const articles = html.match(/<article.*?<\/article>/g)
  expect(articles).toHaveLength(3)
  expect(articles?.[0]).toMatch(/First counts.*Lin.*Requested changes.*Include archived rows/)
  expect(articles?.[1]).toMatch(/Updated counts.*Passed.*totals.txt.*Lin.*Approved.*Totals match/)
  expect(articles?.[2]).toContain('<blockquote>Updated counts</blockquote>')
  expect(html).not.toContain('review-approve-')
  expect(html).not.toContain('<pre>')
})

it('offers controls only to an independent eligible reviewer on the current open version', () => {
  const assigned = { ...submission, data: { ...submission.data, reviewerId: reviewer.id } }
  expect(render([assigned])).toContain('review-comment-v2')
  for (const actor of [bot, { ...reviewer, role: 'viewer' }, { ...reviewer, role: 'admin', id: 'other' }]) {
    expect(render([assigned], { actor })).not.toContain('review-comment-')
  }
  expect(render([submission], { actor: bot })).not.toContain('review-comment-')
  expect(render([submission], { changes: { revision: 4 } })).not.toContain('review-comment-')
  expect(render([submission], { changes: { status: 'Canceled' } })).not.toContain('review-comment-')
  for (const changes of [{ status: 'In Progress' }, { assigneeId: reviewer.id }, { assignment: 'pending' as const }]) {
    const html = render([submission], { changes })
    expect(html).not.toContain('review-complete-v2')
    expect(html).toContain('review-approve-v2')
  }
  const human = { ...submission, actorId: reviewer.id }
  expect(render([human])).toContain('record-v2" open')
  for (const html of [render([submission], { version: 'v1' }), render([human])]) {
    expect(html).toContain('<details data-testid="record-v2"')
    expect(html).toContain('name="answer"')
    expect(html).not.toContain('thread-result-')
  }
})

it('shows assignment feedback for accepted rework but not for unrelated work or an older request', () => {
  const changes = { status: 'In Progress' }
  const html = render([request, first], { changes })
  expect(html).toContain('assignment-status')
  expect(html).toContain('Update koi-runner to 1.3.0')
  expect(render([request, first], { changes, lang: 'zh' })).toContain('更新 koi-runner 至 1.3.0')
  for (const records of [
    [],
    [submission],
    [request, first, submission],
    [first, request, { ...submission, actorId: reviewer.id }],
  ]) {
    expect(render(records, { changes })).not.toContain('assignment-status')
  }
  expect(render([request, first])).not.toContain('assignment-status')
})

it('sends only explicit checks and completion and keeps feedback separate from evidence', () => {
  const fields = new FormData()
  fields.set('result-0', 'pending')
  expect(reviewBody('changes', '  \n', [check], fields)).toBeUndefined()
  expect(reviewBody('approve', ' ', [check], fields)).toEqual({ decision: 'approve' })
  expect(reviewBody('complete', '', [check], fields)).toEqual({ decision: 'approve', complete: true })
  fields.set('result-0', 'failed')
  expect(reviewBody('changes', '  Include archived rows.  ', [check], fields)).toEqual({
    decision: 'changes',
    comment: 'Include archived rows.',
    verification: [{ index: 0, result: 'failed' }],
  })
  fields.set('result-0', 'passed')
  fields.set('evidence-0', ' a.csv， b.csv ')
  expect(reviewBody('complete', '', [check], fields)).toEqual({
    decision: 'approve',
    complete: true,
    verification: [{ index: 0, result: 'passed', evidence: ['a.csv', 'b.csv'] }],
  })
})

it.each(['RUN_ACTIVE', 'NOT_IN_REVIEW', 'BLOCKED', 'REVIEW_COMMENT_REQUIRED', 'EVIDENCE_REQUIRED', 'REVIEW_REQUIRED'])(
  'explains %s in both languages',
  (code) => {
    const error = new ClientError(409, code, code)
    expect(reviewError(error, (zh) => zh)).toMatch(/[一-龥]/)
    expect(reviewError(error, (_, en) => en)).toMatch(/[a-z]/)
  },
)

it.each([bot, reviewer])(
  'shows inline and deferred submission reports in the issue thread for $type authors',
  ({ id }) => {
    vi.stubGlobal('location', new URL('https://koi.invalid'))
    try {
      const record = { ...submission, actorId: id }
      const content = {
        blocks: [
          { type: 'visual', summary: 'Daily counts', source: 'root = BarChart("Counts", "days", "day", "done")' },
        ],
        datasets: { days: [{ day: 'Monday', done: 5 }] },
      }
      const inline = render([{ ...record, data: { ...record.data, content } }])
      expect(inline).toMatch(/<article[^>]*>.*Daily counts.*>Expand<.*<\/article>/s)
      const deferred = render([{ ...record, data: { ...record.data, contentDeferred: true } }])
      expect(deferred).toMatch(/<article[^>]*>.*Updated counts.*Load full report.*<\/article>/s)
    } finally {
      vi.unstubAllGlobals()
    }
  },
)
