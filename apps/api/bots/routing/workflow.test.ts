import { expect, onTestFinished } from 'vitest'
import { acceptAssignment, register, startRun } from '../../../../modules/execution/index.ts'
import type { RecordItem } from '../../../../packages/contracts/index.ts'
import type { Configured, Context } from '../../core.ts'
import { fixture, scenario } from './automatic.fixture.ts'

const handlers = new Map<string, (c: Context) => Promise<unknown>>()
register((method, path, fn) => handlers.set(`${method} ${path}`, fn))

const statuses = ['To Do', 'In Progress', 'In Review', 'Done']
const transitions = { 'To Do': ['In Progress', 'In Review'], 'In Progress': ['In Review'] }

async function start(dispatch: 'automatic' | 'normal', workflows: Configured['workflows'] = {}) {
  const { c, db, issue, place, close } = await fixture()
  onTestFinished(close)
  await db.query('update projects set statuses=$2,transitions=$3,workflows=$4 where id=$1', [
    issue.projectId,
    statuses,
    transitions,
    workflows,
  ])
  const route = await place(1)
  const before = dispatch === 'normal' ? await acceptAssignment(c, issue) : issue
  expect(before.status).toBe('To Do')
  c.automaticDispatch = dispatch === 'automatic'
  c.body = { ...route, scope: 'write', version: before.version }
  const run = await startRun(c)
  c.automaticDispatch = false
  c.params = { id: run.id }
  async function post(action: 'submit' | 'finish', summary: string) {
    c.body = { credential: route.credential, summary }
    return handlers.get(`POST /runs/:id/${action}`)!(c)
  }
  return {
    db,
    before,
    run,
    current: () => c.issue(issue.id),
    transition: (status: string, version: number) => c.update(issue.id, { status, version }),
    submit: (summary: string) => post('submit', summary) as Promise<RecordItem>,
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
