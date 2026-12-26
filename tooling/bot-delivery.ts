import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import type { DeliveryView } from '../packages/operations/delivery.ts'
import {
  type Bot,
  Client,
  type Issue,
  type Me,
  type Project,
  type RecordItem,
  type Run,
} from '../packages/sdk/index.ts'

type Start = { agentId: string; bindingId: string; credential: string }
const denied = (request: Promise<unknown>, code: string) => assert.rejects(request, { code })

async function secondDevice(admin: Client, root: string, projectId: string) {
  const station = await admin.post<{ id: string; pairCode: string }>('/devices', {
    name: 'Synthetic recovery',
    purpose: 'dedicated',
    trust: 1,
  })
  const device = new Client({ version: 'v2', workspace: admin.workspace!, baseUrl: admin.baseUrl })
  const path = '/devices/' + station.id
  const { credential } = await device.post<{ credential: string }>(path + '/pair', { pairCode: station.pairCode })
  const connection = await admin.post<{ id: string }>(root + '/connections', {
    engine: 'codex',
    provider: 'synthetic',
    auth: 'local',
    models: ['default'],
  })
  await admin.post(root + '/runners', { runnerId: station.id })
  const tools = ['inspect']
  const { agentId } = await admin.post<{ agentId: string }>(root + '/agents', {
    runnerId: station.id,
    connectionId: connection.id,
    model: 'default',
    name: 'Recovery',
    tools,
  })
  const { id: bindingId } = await admin.post<{ id: string }>(root + '/bindings', {
    agentId,
    runnerId: station.id,
    projectId,
  })
  await device.post(path + '/report', {
    credential,
    engines: ['codex'],
    modes: ['scratch'],
    isolated: true,
    accepting: true,
    tools,
    slots: 1,
    os: 'synthetic',
    arch: 'synthetic',
    approved: [bindingId],
  })
  await admin.v2('PUT', root + '/budget', { dailyRuns: 100, slots: 2 })
  return { agentId, bindingId, credential }
}

export async function verify(admin: Client, bot: Bot, self: Client, project: Project, startParams: Start) {
  const root = '/bots/' + bot.id
  const reviewerId = (await admin.get<Me>('/me')).actor.id
  const next = await secondDevice(admin, root, project.id)
  const issue = await admin.post<Issue>('/issues', {
    projectId: project.id,
    title: 'Restore portable work',
    criteria: ['Evidence supplied'],
  })
  const ref = '/issues/' + issue.id
  const view = () => admin.get<DeliveryView>(root + '/delivery?projectId=' + project.id)
  const intent = (body: object) => admin.post(root + '/delivery/' + issue.id, body)
  await intent({ intent: 'assign', version: issue.version })
  const pending = await self.get<Issue>(ref)
  assert.equal(pending.assignment, 'pending')
  assert.equal((await view()).runs.filter((r) => r.issueId === issue.id).length, 0)
  const start = (args: Start, extra: object = {}) => self.post<Run>(ref + '/start', { ...args, ...extra })
  await denied(start(startParams), 'NOT_ACCEPTED')
  const accepted = await self.post<Issue>(ref + '/accept', { version: pending.version })
  await intent({
    intent: 'schedule',
    version: accepted.version,
    notBefore: new Date(Date.now() + 3600000).toISOString(),
  })
  await denied(start(startParams), 'TOO_EARLY')
  await intent({ intent: 'request', version: accepted.version })
  const race = await Promise.allSettled([start(startParams), start(startParams)])
  const won = race.find((r) => r.status === 'fulfilled')
  assert(won && race.filter((r) => r.status === 'fulfilled').length === 1)
  assert(race.some((r) => r.status === 'rejected' && ['RUN_ACTIVE', 'AT_CAPACITY'].includes(r.reason.code)))
  const first = won.value
  assert.equal(first.data?.agentId, startParams.agentId)
  assert(
    Array.isArray(first.data?.home) &&
      first.data.home.some((f) => f.path === 'SOUL.md' && f.digest.length === 64) &&
      first.data.home.every((f) => !('content' in f) && !f.path.startsWith('knowledge/private/')),
  )
  const on =
    (r: Run, params: Start) =>
    (action: string, body: object = {}, key?: string) =>
      self.post<RecordItem>(`/runs/${r.id}/${action}`, { ...body, credential: params.credential }, key)
  const old = on(first, startParams)
  await denied(self.post(`/runs/${first.id}/heartbeat`, {}), 'DEVICE_DENIED')
  await old('suspend', { reason: 'Wait for inputs' })
  await denied(self.post(`/runs/${first.id}/resume`, {}), 'DEVICE_DENIED')
  await old('resume')
  const live = await admin.post<RecordItem>(`/runs/${first.id}/guide`, { message: 'Report progress' })
  const heartbeat = await self.post<{ guidance: RecordItem[] }>(`/runs/${first.id}/heartbeat`, {
    credential: startParams.credential,
  })
  assert(heartbeat.guidance.some((r) => r.id === live.id && r.data.status === 'sent'))
  for (const status of ['received', 'declined']) await old('acknowledge', { guidanceId: live.id, status })
  const helper = await start(next, { primaryId: first.id })
  assert.notEqual(helper.data?.worktreeId, first.data?.worktreeId)
  const assist = on(helper, next)
  await denied(assist('submit', { summary: 'Not primary' }), 'PRIMARY_REQUIRED')
  await assist('finish', { summary: 'Tested', artifacts: ['patch.diff'] })
  await denied(old('submit', { summary: 'Unreconciled' }), 'HELPER_UNRESOLVED')
  await old('reconcile', { helperId: helper.id, decision: 'accepted', reason: 'Clean patch' })
  const other = await start(next, { primaryId: first.id })
  await on(other, next)('finish', { summary: 'Alternative', artifacts: ['patch.diff'] })
  await denied(
    old('reconcile', { helperId: other.id, decision: 'accepted', reason: 'Check overlap' }),
    'PATCH_CONFLICT',
  )
  await old('reconcile', { helperId: other.id, decision: 'resolved', reason: 'Kept only test changes' })
  const guide = await admin.post<RecordItem>(`/runs/${first.id}/guide`, {
    message: 'Check baseline',
    delivery: 'checkpoint',
  })
  const ack = (status: string) => old('acknowledge', { guidanceId: guide.id, status })
  await denied(ack('adopted'), 'STALE_GUIDANCE')
  await denied(ack('received'), 'CHECKPOINT_REQUIRED')
  const bytes = Buffer.from('synthetic patch')
  const file = await self.post<RecordItem>('/files', {
    issueId: issue.id,
    name: 'patch.diff',
    content: bytes.toString('base64'),
  })
  const portable = {
    baseline: 'synthetic-v1',
    tests: 'Passed locally',
    fileIds: [file.id],
    remaining: 'Review',
    next: 'Verify',
    external: 'none',
  }
  await denied(
    old('checkpoint', { summary: 'Not uploaded', portable: { ...portable, fileIds: [randomUUID()] } }),
    'ARTIFACT_UNAVAILABLE',
  )
  const unknown = await old('checkpoint', {
    summary: 'Await external reconciliation',
    portable: { ...portable, external: 'unknown' },
  })
  const plan = { agentId: next.agentId, bindingId: next.bindingId, reason: 'Move to recovery station' }
  await denied(admin.post(`/delivery/checkpoints/${unknown.id}/switch`, plan), 'EXTERNAL_RESULT_UNKNOWN')
  const key = randomUUID()
  const save = () => old('checkpoint', { summary: 'Patch saved', portable }, key)
  const cp = await save()
  assert.equal((await save()).id, cp.id)
  assert.equal((await ack('received')).data.status, 'received')
  assert.equal((await ack('adopted')).data.status, 'adopted')
  assert.equal((await admin.get<Issue>(ref)).revision, accepted.revision)
  const continuation = {
    checkpointId: cp.id,
    baseline: portable.baseline,
    files: [{ id: file.id, digest: createHash('sha256').update(bytes).digest('hex') }],
  }
  await denied(start(next, { continuation }), 'SWITCH_NOT_APPROVED')
  await denied(self.post(`/delivery/checkpoints/${cp.id}/switch`, plan), 'FORBIDDEN')
  await admin.post(`/delivery/checkpoints/${cp.id}/switch`, plan)
  await denied(start(next, { continuation: { ...continuation, baseline: 'stale' } }), 'CHECKPOINT_MISMATCH')
  await old('heartbeat')
  const originalDevice = new Client({ version: 'v2', workspace: admin.workspace!, baseUrl: admin.baseUrl })
  const available = (accepting: boolean) =>
    originalDevice.post(`/devices/${first.data?.runnerId}/report`, {
      credential: startParams.credential,
      accepting,
      engines: ['codex'],
      modes: ['scratch'],
      isolated: true,
      tools: [],
      slots: 1,
      os: 'synthetic',
      arch: 'synthetic',
      approved: [startParams.bindingId],
    })
  await available(false)
  await denied(old('heartbeat'), 'DEVICE_REFUSED')
  const current = await start(next, { continuation })
  await available(true)
  assert.equal(current.actorId, bot.id)
  assert.equal(current.data?.previousRunId, first.id)
  assert.equal(current.data?.activityId, first.data?.activityId)
  assert.notEqual(current.data?.runnerId, first.data?.runnerId)
  await denied(old('heartbeat'), 'STALE_RUN')
  await denied(old('submit', { summary: 'Late' }), 'STALE_RUN')
  const execute = on(current, next)
  const target = { tool: 'inspect', target: 'patch.diff' }
  const request = await execute('tool-request', {
    ...target,
    reason: 'Verify result',
    risk: 'Local read',
    minutes: 10,
    toId: reviewerId,
  })
  const grant = { ...target, version: request.data.version, decision: 'once' }
  const decide = (patch: object = {}) => admin.post(`/delivery/approvals/${request.id}`, { ...grant, ...patch })
  await denied(decide({ target: 'other' }), 'STALE_APPROVAL')
  await decide()
  await denied(decide(), 'ALREADY_RESOLVED')
  const use = (patch: object = {}) =>
    execute('tool-use', { ...target, version: request.data.version, requestId: request.id, ...patch })
  await denied(use({ target: 'other' }), 'STALE_APPROVAL')
  await use()
  await denied(use(), 'NOT_GRANTED')
  const submit = (revision: number) =>
    execute('submit', { summary: 'Verified patch', revision, reviewerId, evidence: [file.id] })
  const v1 = await submit(accepted.revision)
  const review = (r: RecordItem) => `/submissions/${r.id}/review`
  await denied(self.post(review(v1), { decision: 'approve' }), 'SELF_REVIEW')
  await admin.post(review(v1), { decision: 'changes', comment: 'Add coverage' })
  const update = (version: number) => admin.patch<Issue>(ref, { version, description: 'Include coverage' })
  await denied(update(accepted.version), 'VERSION_CONFLICT')
  const submitted = await admin.get<Issue>(ref)
  assert.equal(submitted.status, 'In Progress')
  assert.equal(submitted.revision, accepted.revision)
  const revised = await update(submitted.version)
  await denied(submit(accepted.revision), 'REVISION_CHANGED')
  const v2 = await submit(revised.revision)
  assert.equal(v2.data.previousId, v1.id)
  assert.equal((await admin.get<Issue>(ref)).status, 'In Review')
  await admin.post(review(v2), { decision: 'approve', verification: [{ index: 0, result: 'passed' }] })
  await execute('finish', { summary: 'Ready' })
  assert.equal((await admin.get<Issue>(ref)).status, 'In Review')
  const revoked = await start(next)
  const binding = root + '/bindings/' + next.bindingId
  await admin.patch(binding, { state: 'paused' })
  await denied(on(revoked, next)('heartbeat'), 'BINDING_UNAVAILABLE')
  await admin.patch(binding, { state: 'active' })
  await denied(on(revoked, next)('heartbeat'), 'ROUTE_REVOKED')
  await admin.post(`/runs/${revoked.id}/cancel`, { reason: 'Reauthorize after binding change' })
  const controls = {
    run: '',
    activity: '',
    agent: next.agentId,
    binding: next.bindingId,
    device: current.data?.runnerId,
    bot: bot.id,
    project: project.id,
    workspace: admin.workspace,
  }
  for (const [scope, id] of Object.entries(controls)) {
    const run = await start(next)
    const helper = scope === 'run' ? await start(startParams, { primaryId: run.id }) : undefined
    const targetId = id || (scope === 'run' ? run.id : run.data?.activityId)
    const command = (action: string) =>
      admin.post<{ deviceStop: string; revoked: string[] }>('/delivery/control', {
        scope,
        targetId,
        action,
        reason: 'Synthetic stop',
      })
    const checkStoppedRuns = async (ids: string[]) => {
      for (const runId of ids) {
        const saved = await admin.get<Run>(`/runs/${runId}`)
        assert.equal(saved.status, 'canceled', runId)
        assert.equal(saved.data?.deviceStop, 'unconfirmed', runId)
      }
    }
    const stop = await command('stop')
    assert.equal(stop.deviceStop, 'unconfirmed')
    assert(stop.revoked.includes(run.id))
    if (helper) assert(stop.revoked.includes(helper.id))
    await checkStoppedRuns(stop.revoked)
    if (id) await denied(start(next), 'EXECUTION_STOPPED')
    await command('resume')
    await checkStoppedRuns(stop.revoked)
    await denied(on(run, next)('heartbeat'), 'STALE_RUN')
  }
  const history = await view()
  assert.equal(history.records.find((r) => r.id === v2.id)?.data.status, 'approved')
  assert.equal(history.records.find((r) => r.id === v1.id)?.data.status, 'changes')
  assert(![startParams.credential, next.credential].some((value) => JSON.stringify(history).includes(value)))
  return { issueId: issue.id, runId: current.id, checkpointId: cp.id, submissionId: v2.id }
}
