import { randomUUID } from 'node:crypto'
import { expect, onTestFinished } from 'vitest'
import { acceptAssignment, register, startRun } from '../../../../modules/execution/index.ts'
import type { RecordItem } from '../../../../packages/contracts/index.ts'
import type { Configured, Context } from '../../core.ts'
import { tenant } from '../../session.ts'
import { fixture, scenario } from './automatic.fixture.ts'

const handlers = new Map<string, (c: Context) => Promise<unknown>>()
register((method, path, fn) => handlers.set(`${method} ${path}`, fn))

const statuses = ['To Do', 'In Progress', 'In Review', 'Done']
const transitions = {
  'To Do': ['In Progress', 'In Review'],
  'In Progress': ['In Review'],
  'In Review': ['In Progress', 'Done'],
}

async function start(dispatch: 'automatic' | 'normal', workflows: Configured['workflows'] = {}) {
  const { c, db, issue, place, close } = await fixture()
  onTestFinished(close)
  await db.query('update projects set statuses=$2,transitions=$3,workflows=$4 where id=$1', [
    issue.projectId,
    statuses,
    transitions,
    workflows,
  ])
  const reviewer = randomUUID()
  await db.query(`insert into members(actor_id,name,type,role) values($1,'Reviewer','human','member')`, [reviewer])
  const route = await place(1)
  const before = dispatch === 'normal' ? await acceptAssignment(c, issue) : issue
  expect(before.status).toBe('To Do')
  c.automaticDispatch = dispatch === 'automatic'
  c.body = { ...route, scope: 'write', version: before.version }
  const run = await startRun(c)
  c.automaticDispatch = false
  c.params = { id: run.id }
  async function post(action: 'submit' | 'finish', summary: string, reviewerId?: string) {
    await tenant(db, c.actor, c.workspace.id)
    c.body = { credential: route.credential, summary, reviewerId }
    return handlers.get(`POST /runs/:id/${action}`)!(c)
  }
  return {
    db,
    before,
    run,
    current: () => c.issue(issue.id),
    transition: (status: string, version: number) => c.update(issue.id, { status, version }),
    reviewer,
    submit: (summary: string, reviewerId?: string) => post('submit', summary, reviewerId) as Promise<RecordItem>,
    async review(submission: RecordItem, body: Record<string, unknown>, id: string = reviewer) {
      const actor = await tenant(db, { id, name: '' }, c.workspace.id)
      actor.params = { id: submission.id }
      actor.body = body
      await db.query('savepoint decision')
      try {
        return await handlers.get('POST /submissions/:id/review')!(actor)
      } catch (error) {
        await db.query('rollback to decision')
        throw error
      } finally {
        await db.query('release decision')
      }
    },
    finish: () => post('finish', 'Execution finished'),
    async history() {
      const { rows } = await db.query(
        `select data->>'status' as status from events where issue_id=$1 and action='issue.transitioned' order by seq`,
        [issue.id],
      )
      return rows.map((row) => row.status)
    },
  }
}

scenario('automatic primary work enters progress, then review only once across two submissions', async () => {
  const { before, run, current, submit, history } = await start('automatic')
  const { version, revision } = before
  expect(run.revision).toBe(revision)
  expect(await current()).toMatchObject({
    assignment: 'accepted',
    status: 'In Progress',
    version: version + 2,
    revision,
  })

  const first = await submit('Initial work')
  expect(first).toMatchObject({ kind: 'submission', data: { runId: run.id, version: 1, revision, status: 'open' } })
  const review = { status: 'In Review', version: version + 3, revision }
  expect(await current()).toMatchObject(review)

  const second = await submit('Updated work')
  expect(second.data).toMatchObject({ version: 2, previousId: first.id, revision, status: 'open' })
  expect(await current()).toMatchObject(review)
  expect(await history()).toEqual(['In Progress', 'In Review'])
})

scenario('finishing a run without submitting does not move the issue to review', async () => {
  const { current, finish, history } = await start('automatic')
  const running = await current()
  expect(await finish()).toMatchObject({ status: 'succeeded' })
  expect(await current()).toEqual(running)
  expect(await history()).not.toContain('In Review')
})

scenario('an accepted Bot can submit directly from To Do to In Review', async () => {
  const { before, current, submit, history } = await start('normal')
  expect((await current()).status).toBe('To Do')
  await submit('Ready for review')
  expect(await current()).toMatchObject({ status: 'In Review', version: before.version + 1, revision: before.revision })
  expect(await history()).toEqual(['In Review'])
})

scenario('submission preserves a later QA stage even if it allows review', async () => {
  const { current, transition, submit, history } = await start('automatic', {
    Task: {
      statuses: [...statuses, 'QA'],
      transitions: { ...transitions, 'In Progress': ['QA'], QA: ['In Review'] },
    },
  })
  const qa = await transition('QA', (await current()).version)
  await submit('Checks ready')
  expect(await current()).toEqual(qa)
  expect(await history()).toEqual(['In Progress', 'QA'])
})

scenario.each([
  { reason: 'custom status names', task: { statuses: ['To Do', 'Working'], transitions: { 'To Do': ['Working'] } } },
  { reason: 'missing transitions', task: { statuses, transitions: { 'To Do': ['Done'] } } },
  {
    reason: 'admin-only transitions',
    task: { statuses, transitions, roles: { 'In Progress': ['admin'], 'In Review': ['admin'] } },
  },
])('a custom workflow with $reason preserves the formal submission without moving the issue', async ({ task }) => {
  const { db, before, run, current, submit, history } = await start('automatic', { Task: task })
  const submission = await submit('Work awaiting review')
  const { rows } = await db.query(`select id, actor_id, data from records where issue_id=$1 and kind='submission'`, [
    before.id,
  ])
  expect(rows).toMatchObject([
    {
      id: submission.id,
      actor_id: before.assigneeId,
      data: { runId: run.id, status: 'open', version: 1, revision: before.revision },
    },
  ])
  expect(await current()).toMatchObject({
    assignment: 'accepted',
    status: 'To Do',
    version: before.version + 1,
    revision: before.revision,
  })
  expect(await history()).toEqual([])
})

const complete = { decision: 'approve', complete: true }
const changes = { decision: 'changes', comment: 'Add a regression test' }

scenario('review sends the same work back, keeps versioned feedback and closes only the new delivery', async () => {
  const { db, submit, current, review, finish, history, reviewer } = await start('automatic')
  const v1 = await submit('First draft', reviewer)
  const original = await current()
  await expect(review(v1, complete, v1.actorId)).rejects.toMatchObject({ code: 'SELF_REVIEW' })
  await expect(review(v1, { decision: 'changes' })).rejects.toMatchObject({ code: 'REVIEW_COMMENT_REQUIRED' })
  await expect(review(v1, { ...changes, complete: true })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await review(v1, changes)
  expect(await current()).toMatchObject({
    status: 'In Progress',
    assigneeId: v1.actorId,
    assignment: 'accepted',
    revision: original.revision,
  })
  await expect(submit('Changed reviewer', randomUUID())).rejects.toMatchObject({ code: 'REVIEWER_CHANGED' })
  const v2 = await submit('Includes regression test')
  expect(v2.data).toMatchObject({ status: 'open', previousId: v1.id, version: 2, reviewerId: reviewer, toId: reviewer })
  await expect(review(v1, complete)).rejects.toMatchObject({ code: 'STALE_SUBMISSION' })
  await expect(review(v2, complete)).rejects.toMatchObject({ code: 'RUN_ACTIVE' })
  await finish()
  await review(v2, complete)
  expect((await current()).status).toBe('Done')
  expect(await history()).toEqual(['In Progress', 'In Review', 'In Progress', 'In Review', 'Done'])
  const { rows } = await db.query(`select data from records where kind='review' and issue_id=$1 order by id`, [
    original.id,
  ])
  expect(rows.map((r) => r.data)).toMatchObject([
    { submissionId: v1.id, ...changes },
    { submissionId: v2.id, decision: 'approve' },
  ])
})

scenario('blocked completion leaves the review open; approval alone does not close work', async () => {
  const { db, submit, current, review, finish } = await start('automatic')
  const submission = await submit('Awaiting external dependency')
  await finish()
  await db.query(
    `insert into records(kind,actor_id,issue_id,project_id,data) values('blocker',principal(),$1,$2,'{"status":"open","blocking":true}')`,
    [submission.issueId, (await current()).projectId],
  )
  await expect(review(submission, complete)).rejects.toMatchObject({ code: 'BLOCKED' })
  expect(
    (await db.query(`select data->>'status' as status from records where id=$1`, [submission.id])).rows[0].status,
  ).toBe('open')
  await review(submission, { decision: 'approve' })
  expect((await current()).status).toBe('In Review')
})

scenario('review cannot bypass a project role restriction or trigger rework without a legal return path', async () => {
  const { db, submit, current, review, finish } = await start('automatic', {
    Task: { statuses, transitions, roles: { Done: ['admin'] } },
  })
  const submission = await submit('Workflow guard')
  await finish()
  await expect(review(submission, complete)).rejects.toMatchObject({ code: 'TRANSITION_FORBIDDEN' })
  await db.query(
    `update projects set workflows=jsonb_set(workflows,'{Task,roles}', '{"In Progress":["admin"]}') where id=$1`,
    [(await current()).projectId],
  )
  await review(submission, changes)
  expect((await current()).status).toBe('In Review')
  expect(
    (await db.query(`select data from events where action='review.completed' and issue_id=$1`, [submission.issueId]))
      .rows[0].data,
  ).not.toHaveProperty('rework')
})
