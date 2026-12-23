import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture, baseUrl } from './fixture.ts'
import {
  Client,
  ClientError,
  issueSchema,
  type Issue,
  type Page,
  type RecordItem,
  type Run,
} from '../packages/sdk/index.ts'
import { pool } from '../apps/api/config.ts'
import { transaction, scope } from '../apps/api/session.ts'
const report = (ac: string, observed: string) => console.log(JSON.stringify({ ac, observed }))
async function rejected(request: Promise<unknown>, status: number, code?: string) {
  await assert.rejects(request, (e) => e instanceof ClientError && e.status === status && (!code || code === e.code))
}
const a = await fixture('A'),
  b = await fixture('B')
const A = a.admin,
  B = b.admin
const first = { title: '检索 Search', projectId: a.project.id },
  key = randomUUID()
const aa = await Promise.all([A.post<Issue>('/issues', first, key), A.post<Issue>('/issues', first, key)])
assert.deepEqual(aa[0], aa[1])
const issue = issueSchema.parse(aa[0]),
  id = issue.id
await rejected(A.post('/issues', { ...first, title: 'changed' }, key), 409, 'IDEMPOTENCY_CONFLICT')
const other = await B.post<Issue>('/issues', { title: 'B', projectId: b.project.id })
assert.equal(other.key, issue.key)
assert.equal((await B.get<Issue>('/issues/' + issue.key)).id, other.id)
await rejected(B.get('/issues/' + id), 404)
await rejected(B.post('/issues', { projectId: b.project.id, title: 'cross', parentId: id }), 422)
const db = await pool.connect()
try {
  const role = (await db.query(`select rolsuper,rolbypassrls from pg_roles where rolname=current_user`)).rows[0]
  assert.deepEqual(role, { rolsuper: false, rolbypassrls: false })
  for (const f of [a, b, a]) {
    assert.equal((await db.query('select * from issues')).rowCount, 0)
    await db.query('begin')
    await scope(db, f.workspace.id, f.owner.actor.id)
    assert.equal((await db.query('select * from issues')).rowCount, 1)
    await db.query('commit')
  }
  await assert.rejects(db.query('delete from events where false'), { code: '42501' })
} finally {
  db.release()
}
report(
  'AC-03/04/05/38',
  'simultaneous idempotent creates persisted once; same key A/B isolated, missing context denied, audit delete denied',
)
const parent = await A.post<Issue>('/issues', { projectId: a.project.id, title: 'Epic', type: 'Epic' })
await A.patch('/issues/' + id, { parentId: parent.id, version: issue.version })
await rejected(A.patch('/issues/' + id, { title: 'stale', version: issue.version }), 409, 'VERSION_CONFLICT')
await rejected(A.patch('/issues/' + parent.id, { parentId: id }), 409, 'CYCLIC_WAIT')
const rolePath = `/projects/${a.project.id}/roles`,
  p = '/issues/' + id
await A.patch(`/projects/${a.project.id}`, {
  workflows: {
    Epic: {
      waitForChildren: true,
      statuses: ['To Do', 'In Progress', 'Done'],
      transitions: { 'To Do': ['In Progress'], 'In Progress': ['Done'] },
    },
  },
})
await rejected(A.patch('/issues/' + id, { blockedBy: [parent.id] }), 409, 'CYCLIC_WAIT')
await rejected(A.patch('/issues/' + parent.id, { status: 'Done' }), 409, 'INVALID_TRANSITION')
let confirmation: string | undefined
for (const dryRun of [true, false]) {
  const result = await A.post<{ confirmation: string }>('/issues/bulk', {
    ids: [id, parent.id],
    changes: { priority: 'High' },
    dryRun,
    confirmation,
  })
  confirmation = result.confirmation
  if (dryRun)
    await rejected(
      A.post('/issues/bulk', { ids: [id], changes: { priority: 'High' }, dryRun: false, confirmation }),
      409,
      'CONFIRMATION_EXPIRED',
    )
  assert.equal((await A.get<Issue>(p)).priority, dryRun ? 'Medium' : 'High')
}
await rejected(A.post('/issues/bulk', { ids: [id, other.id], changes: { priority: 'Low' }, dryRun: false }), 404)
assert.equal((await A.get<Issue>(p)).priority, 'High')
assert.equal((await A.get<Page<Issue>>('/issues?q=' + encodeURIComponent('检索'))).total, 1)
report(
  'AC-06/07/08/09',
  'version conflict, joint cycle and invalid transition rejected, bulk preview and rollback checked by readback',
)
const [x, y] = await Promise.all([a.agent('Atlas'), a.agent('Nova')])
const claimers = [x, y]
const claims = await Promise.allSettled(claimers.map(({ client }) => client.post<Issue>(p + '/claim', {}, 'claim')))
assert.equal(claims.filter((r) => r.status === 'fulfilled').length, 1)
const winner = claimers[claims.findIndex((r) => r.status === 'fulfilled')]!,
  loser = claimers.find((r) => r !== winner)!
assert.equal((await winner.client.post<Issue>(p + '/claim', {}, 'claim')).assigneeId, winner.actor.id)
const lost = claims.find((r) => r.status === 'rejected')
assert.equal(lost?.reason.status, 409)
const run = await winner.client.post<Run>(p + '/start')
await transaction(async (db) => {
  await scope(db, a.workspace.id, a.owner.actor.id)
  await db.query(`update runs set lease_until=now()-interval '10 seconds' where id=$1`, [run.id])
})
const live = await winner.client.post<Run>(p + '/start')
assert.notEqual(live.id, run.id)
for (const action of ['heartbeat', 'submit'])
  await rejected(winner.client.post(`/runs/${run.id}/${action}`, { summary: 'late' }), 409)
const update = await A.patch<Issue>(p, { criteria: ['中文搜索', '英文搜索'] })
const submit = `/runs/${live.id}/submit`,
  delivery = { summary: 'search supported', artifacts: ['report.csv'], reviewerId: loser.actor.id }
await rejected(winner.client.post(submit, delivery), 409, 'REVISION_CHANGED')
const submission = await winner.client.post<RecordItem>(submit, { ...delivery, revision: update.revision })
const review = `/submissions/${submission.id}/review`
await rejected(winner.client.post(review, { decision: 'approve' }), 403, 'SELF_REVIEW')
await rejected(A.patch(p, { status: 'Done' }), 409, 'REVIEW_REQUIRED')
await loser.client.post(review, {
  decision: 'approve',
  verification: [0, 1].map((index) => ({ index, result: 'passed' })),
})
await winner.client.post(`/runs/${live.id}/finish`)
assert.equal((await A.patch<Issue>(p, { status: 'Done' })).status, 'Done')
assert.equal((await A.get<Issue>('/issues/' + parent.id)).status, 'To Do')
report(
  'AC-20/21/22/25/26',
  'one concurrent claimant; replay clean, old execution fenced, changed revision acknowledged, independent Agent review verified 2 criteria and did not close parent',
)
const attachment = await A.post<RecordItem>('/files', {
  issueId: id,
  name: 'test.txt',
  content: Buffer.from('attachment').toString('base64'),
})
const file = async (client: Client) =>
  fetch(`${baseUrl}/api/v1/files/${attachment.id}`, {
    headers: { authorization: 'Bearer ' + client.token, 'x-workspace-id': client.workspace! },
  })
assert.equal(await (await file(winner.client)).text(), 'attachment')
assert.equal((await file(B)).status, 404)
await A.post(rolePath, { actorId: winner.actor.id, role: 'none' })
assert.equal((await file(winner.client)).status, 404)
await rejected(winner.client.get(p + '/context'), 404)
for (const path of ['/issues', '/events?issueId=' + id, '/records?issueId=' + id])
  assert.equal((await winner.client.get<Page<unknown>>(path)).total, 0)
const rotated = await A.post<{ token: string }>(`/agents/${loser.actor.id}/token`, { scope: 'read' })
await rejected(loser.client.get(p), 401)
const limited = new Client({ baseUrl, token: rotated.token })
assert.equal((await limited.get<Issue>(p)).id, id)
await rejected(limited.patch(p, { priority: 'Urgent' }), 403)
await A.post(`/agents/${loser.actor.id}/revoke`)
await rejected(limited.get(p), 401)
report(
  'AC-10/37/38',
  'attachment bytes matched; project revocation denied context, attachment, records, events and search; token rotation, read-only and revocation effective',
)
await pool.end()

const del = await A.post<Issue>('/issues', { ...first, title: 'Delete target' })
const path = '/issues/' + del.id
const preview = await A.post<{ confirmation: string }>(path + '/delete-preview')
await A.patch(path, { title: 'Changed target' })
await rejected(A.delete(path, preview), 409, 'CONFIRMATION_EXPIRED')
await A.delete(path, await A.post(path + '/delete-preview'))
await rejected(A.get(path), 404)
assert.ok((await A.get<Page<{ action: string }>>('/audit')).items.some((i) => i.action === 'issue.deleted'))
report('AC-39', 'changed preview scope and stale delete rejected, reconfirmed delete recorded in immutable journal')
const limitedAgent = await A.post<{ actor: { id: string }; token: string }>('/agents', { name: 'Project only' })
const scoped = new Client({ baseUrl, token: limitedAgent.token })
await rejected(scoped.get('/issues'), 403)
const second = await A.post<{ id: string }>('/projects', { key: 'PRV', name: 'Private' })
await A.post(rolePath, { actorId: limitedAgent.actor.id, role: 'member' })
await A.post('/projects', { key: 'NEW', name: 'New project' })
assert.deepEqual(
  (await scoped.get<Page<{ id: string }>>('/projects')).items.map((p) => p.id),
  [a.project.id],
)
await rejected(scoped.post('/issues', { projectId: second.id, title: 'hidden' }), 404)
const identity = '/identities/' + limitedAgent.actor.id
await rejected(winner.client.patch(identity, { state: 'suspended' }), 403)
await A.patch(identity, { addMaintainer: winner.actor.id })
await winner.client.patch(identity, { description: 'Maintained, not authorized' })
await rejected(winner.client.post(`/agents/${limitedAgent.actor.id}/token`), 403)
await A.patch(identity, { state: 'suspended' })
await rejected(scoped.get('/issues'), 401)
report(
  'AC-03/05/37',
  'no implicit Agent access; explicit grant sees one project, not previously existing or subsequently created private projects; profile maintainer cannot mint credentials; global suspension enforced',
)
