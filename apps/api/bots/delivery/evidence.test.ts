import { randomUUID } from 'node:crypto'
import { expect, onTestFinished } from 'vitest'
import { acceptAssignment, register, startRun } from '../../../../modules/execution/index.ts'
import type { RecordItem } from '../../../../packages/contracts/index.ts'
import type { Context } from '../../core.ts'
import { register as api } from '../../routes.ts'
import { tenant } from '../../session.ts'
import { fixture, scenario } from '../routing/automatic.fixture.ts'

const operations = new Map<string, (c: Context) => Promise<unknown>>()
api((method, path, handler) => operations.set(method + ' ' + path, handler))
register((method, path, handler) => operations.set(method + ' ' + path, handler))

const first = 'a'.repeat(64)
const second = 'b'.repeat(64)
function report(digest: string, exitCode: number) {
  const time = new Date().toISOString()
  return {
    index: 0,
    command: 'test',
    environment: 'isolated',
    startedAt: time,
    finishedAt: time,
    beforeDigest: digest,
    afterDigest: digest,
    exitCode,
    result: 'passed',
    report: 'sha256:' + randomUUID().replaceAll('-', '').repeat(2),
    untested: [],
  }
}

scenario(
  'AC-SD-07 retains failures, fences old reports and requires independent evidence for the current version',
  async () => {
    const { c, db, issue, place, close } = await fixture()
    onTestFinished(close)
    const reviewerId = randomUUID()
    const other = randomUUID()
    for (const id of [reviewerId, other]) {
      await db.query("insert into members(actor_id,name,type,role) values($1,'Verifier','bot','member')", [id])
      await db.query("insert into bots(actor_id,state) values($1,'active')", [id])
    }
    const route = await place(1)
    const before = await acceptAssignment(c, issue)
    c.body = { ...route, scope: 'write', version: before.version }
    const run = await startRun(c)

    async function post(actorId: string, path: string, id: string, body: object) {
      const actor = await tenant(db, { id: actorId, name: '' }, c.workspace.id)
      actor.params = { id }
      actor.body = { ...body }
      return (await operations.get('POST ' + path)!(actor)) as RecordItem
    }
    const vault = 'f'.repeat(64)
    function submit(digest: string, checks: unknown[], artifacts = ['protected:' + vault, 'diff:' + digest]) {
      return post(c.actor.id, '/runs/:id/submit', run.id, {
        summary: 'All passed',
        credential: route.credential,
        artifacts,
        reviewerId,
        checks,
      })
    }
    function verify(id: string, check?: object, actor: string = reviewerId) {
      return post(actor, '/submissions/:id/verify', id, { index: 0, result: 'passed', evidence: ['All passed'], check })
    }
    async function read(id: string) {
      const actor = await tenant(db, { id: reviewerId, name: '' }, c.workspace.id)
      actor.query = { issueId: issue.id, kind: 'submission' }
      const records = (await operations.get('GET /records')!(actor)) as { items: RecordItem[] }
      return records.items.find((record) => record.id === id)!.data
    }

    const failure = report(first, 1)
    await expect(submit(first, [failure], ['protected:' + vault])).rejects.toMatchObject({
      code: 'INVALID_CODE_ARTIFACT',
    })
    await expect(
      submit(first, [failure], ['diff:' + first, 'diff:' + second, 'protected:' + vault]),
    ).rejects.toMatchObject({ code: 'INVALID_CODE_ARTIFACT' })
    await expect(submit(first, [{ ...failure, command: 'sh -c whoami' }])).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(submit(first, [{ ...failure, trusted: true }])).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(submit(first, [{ ...failure, report: '/private/report' }])).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    const one = await submit(first, [failure])
    expect(one.data).toMatchObject({
      version: 1,
      protectedDigest: vault,
      codeDigest: first,
      verified: false,
      criteria: [{ result: 'failed' }],
      checkHistory: [{ ...failure, outcome: 'failed', source: 'executor', reason: 'exit' }],
    })
    await expect(verify(one.id)).rejects.toMatchObject({ code: 'CHECK_REQUIRED' })
    const two = await submit(second, [failure])
    expect(two.data).toMatchObject({
      version: 2,
      verified: false,
      criteria: [{ result: 'pending' }],
      checkHistory: [{ outcome: 'pending', reason: 'version' }],
    })
    const basis = {
      submissionId: two.id,
      revision: two.data.revision,
      version: 2,
      runId: run.id,
      protectedDigest: vault,
    }
    const rerun = { ...report(second, 0), ...basis }
    await expect(verify(two.id, { ...rerun, protectedDigest: first })).rejects.toMatchObject({
      code: 'CHECK_CONTENT_CHANGED',
    })
    await expect(verify(two.id, { ...rerun, protectedDigest: undefined })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    for (const result of ['passed', 'pending', 'failed', 'waived']) {
      const manual = { index: 0, result, reason: 'manual', evidence: ['All passed'] }
      await expect(post(reviewerId, '/submissions/:id/verify', two.id, manual)).rejects.toMatchObject({
        code: 'CHECK_REQUIRED',
      })
      await expect(
        post(reviewerId, '/submissions/:id/review', two.id, { decision: 'approve', verification: [manual] }),
      ).rejects.toMatchObject({ code: 'CHECK_REQUIRED' })
    }
    await expect(verify(two.id, rerun, c.actor.id)).rejects.toMatchObject({ code: 'SELF_REVIEW' })
    await expect(verify(two.id, rerun, other)).rejects.toMatchObject({ code: 'NOT_REVIEWER' })
    await expect(verify(one.id, rerun)).rejects.toMatchObject({ code: 'STALE_SUBMISSION' })
    await expect(verify(two.id, { ...failure, ...basis })).rejects.toMatchObject({ code: 'CHECK_CONTENT_CHANGED' })
    for (const stale of [{ revision: 99 }, { version: 1 }, { submissionId: one.id }, { runId: randomUUID() }])
      await expect(verify(two.id, { ...rerun, ...stale })).rejects.toMatchObject({ code: 'CHECK_VERSION_CHANGED' })
    await expect(verify(two.id, { ...report(second, 0), ...basis, afterDigest: first })).resolves.toMatchObject({
      data: { result: 'pending' },
    })
    await expect(verify(two.id, { ...report(second, 0), ...basis, untested: ['browser'] })).resolves.toMatchObject({
      data: { result: 'pending' },
    })
    await expect(verify(two.id, { ...report(second, 2), ...basis })).resolves.toMatchObject({
      data: { result: 'failed' },
    })
    expect(await read(two.id)).toMatchObject({ verified: false, criteria: [{ result: 'failed' }] })
    await expect(verify(two.id, rerun)).resolves.toMatchObject({ data: { result: 'passed', verifierId: reviewerId } })
    await expect(verify(two.id, rerun)).rejects.toMatchObject({ code: 'CHECK_ALREADY_RECORDED' })
    expect(await read(two.id)).toMatchObject({
      version: 2,
      verified: true,
      criteria: [{ result: 'passed' }],
      checkHistory: [
        { reason: 'version' },
        { reason: 'drift' },
        { reason: 'incomplete' },
        { reason: 'exit' },
        { reason: 'verified', actorId: reviewerId },
      ],
    })
    expect(await read(one.id)).toMatchObject({ verified: false, criteria: [{ result: 'failed' }] })
    const three = await submit(second, [report(second, 0)])
    expect(three.data).toMatchObject({
      verified: false,
      criteria: [{ result: 'pending' }],
      checkHistory: [{ reason: 'self-report' }],
    })
    await expect(verify(three.id, rerun)).rejects.toMatchObject({ code: 'CHECK_VERSION_CHANGED' })
    await expect(
      verify(three.id, { ...report(second, 0), ...basis, submissionId: three.id, version: 3, report: rerun.report }),
    ).rejects.toMatchObject({ code: 'CHECK_ALREADY_RECORDED' })
    const desktop = await submit(first, [], ['workspace:synthetic', 'diff:' + first])
    expect(desktop.data).toMatchObject({ codeDigest: first, verified: false, checkHistory: [] })
    await expect(verify(desktop.id)).rejects.toMatchObject({ code: 'CHECK_REQUIRED' })
    await db.query("update records set data=data-'checkHistory'-'codeDigest' where id=$1", [desktop.id])
    await expect(verify(desktop.id)).rejects.toMatchObject({ code: 'CHECK_REQUIRED' })
    const legacy = await submit(first, [], ['worktree:synthetic'])
    expect(legacy.data).toMatchObject({ criteria: [], verified: true })
    expect(legacy.data).not.toHaveProperty('codeDigest')
  },
)
