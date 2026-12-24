import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { Client, type Bot, type Project, type Issue, type Run } from '../packages/sdk/index.ts'
import type { Overview } from '../packages/operations/activity.ts'

type Id = { id: string }
export async function verify(admin: Client, bot: Bot, self: Client, project: Project) {
  const projectId = project.id,
    root = `/bots/${bot.id}`,
    path = root + '/activity'
  const view = (client = admin) => client.v2<Overview>('GET', `${path}?projectId=${projectId}`)
  const until = async (predicate: (v: Overview) => boolean) => {
    const end = Date.now() + 20000
    while (Date.now() < end) {
      const state = await view()
      if (predicate(state)) return state
      await wait(300)
    }
    throw Error('B7 activity worker did not reach expected state: ' + predicate.toString())
  }
  const policy = (level: number) => admin.v2('PUT', path + '/policy', { projectId, level, dailyCreates: 1 })
  assert.equal((await view(self)).level, 1)
  await assert.rejects(self.v2('PUT', path + '/policy', { projectId, level: 4 }), { code: 'HUMAN_ADMIN_REQUIRED' })
  const spec = {
    projectId,
    task: 'heartbeat',
    cadence: { type: 'interval', minutes: 30 },
    zone: 'Asia/Shanghai',
    dailyLimit: 1,
  }
  const schedule = await admin.post<Id>(path + '/schedules', spec)
  const control = (action: string, key?: string) =>
    admin.post<{ result: string; count: number }>(path + '/schedules/' + schedule.id, { action }, key)
  // The worker imports a synthetic assignment. Enabling future automation must not replay it.
  const job = await admin.post<Id>('/imports', {
    projectId,
    source: 'cloud',
    mode: 'csv',
    mapping: { identities: { robot: bot.id } },
    csv: 'Issue key,Summary,Status,Assignee\nBSEVEN-73,Historical heartbeat,To Do,robot',
  })
  const source = '/imports/' + job.id
  await admin.post(source + '/confirm')
  type Report = { status: string; rows: { issueId: string }[] }
  let report = await admin.get<Report>(source)
  for (let i = 0; i < 80 && report.status !== 'completed'; i++) {
    assert.notEqual(report.status, 'failed')
    await wait(250)
    report = await admin.get<Report>(source)
  }
  assert.equal(report.status, 'completed')
  const historical = report.rows[0]!.issueId
  assert.equal((await admin.get<Issue>('/issues/' + historical)).assigneeId, bot.id)
  await assert.rejects(admin.post(path + '/wake', { issueId: historical }), { code: 'ISSUE_UNAVAILABLE' })
  await admin.post(source + '/enable')
  assert(!(await view()).wakes.some((w) => w.issueId === historical))
  const key = randomUUID()
  const check = await control('now', key)
  assert.equal(check.result, 'idle')
  assert.equal(check.count, 0)
  assert.deepEqual(await control('now', key), check)
  assert.equal((await control('now')).result, 'budget')
  await control('pause')
  await assert.rejects(control('now'), { code: 'SCHEDULE_PAUSED' })
  await control('resume')
  const runs = async () => (await admin.get<{ runs: Run[] }>(root + '/delivery?projectId=' + projectId)).runs
  assert.equal((await runs()).length, 0)
  const routine = await admin.post<Id>(path + '/schedules', {
    ...spec,
    task: 'blocked',
    cadence: { type: 'once', at: new Date(Date.now() + 1500).toISOString() },
  })
  const issue = await admin.post<Issue>('/issues', { projectId, title: 'B7 scope ' + randomUUID(), assigneeId: bot.id })
  const wake = (priority: string) => admin.post<Id>(path + '/wake', { issueId: issue.id, priority })
  const first = await wake('normal')
  const urgent = await wake('urgent')
  const status = await until(
    (v) =>
      v.schedules.some((s) => s.id === routine.id && !s.enabled && s.lastResult === 'idle') &&
      v.wakes.some((w) => w.id === urgent.id && w.state === 'ready'),
  )
  assert.equal(status.wakes.find((w) => w.id === urgent.id)?.merged, 1)
  assert(!status.wakes.some((w) => w.id === first.id))
  assert.equal((await runs()).length, 0)
  const respond = (type: string) =>
    self.post(path + '/respond', {
      wakeId: urgent.id,
      action: { type, title: 'B7 draft', ...(type === 'create' ? { reason: 'synthetic' } : {}) },
    })
  await assert.rejects(respond('create'), { code: 'AUTONOMY_LIMIT' })
  await policy(0)
  await assert.rejects(respond('draft'), { code: 'AUTONOMY_LIMIT' })
  await policy(1)
  await respond('draft')
  await assert.rejects(respond('draft'), { code: 'STALE_WAKE' })
  const stale = await wake('low')
  const role = (role: string) => admin.post(`/projects/${projectId}/roles`, { actorId: bot.id, role })
  await role('none')
  await assert.rejects(view(self), { code: 'PROJECT_NOT_FOUND' })
  await assert.rejects(wake('urgent'), { code: 'ACTIVITY_DENIED' })
  await role('member')
  assert.equal((await view(self)).wakes.find((w) => w.id === stale.id)?.state, 'stale')
  await policy(2)
  const slots = 3
  const station = await admin.post<Id & { pairCode: string }>('/devices', {
    name: 'B7 synthetic',
    purpose: 'dedicated',
    trust: 1,
    slots,
  })
  const device = new Client({ version: 'v2', workspace: admin.workspace!, baseUrl: admin.baseUrl })
  const { credential } = await device.post<{ credential: string }>(`/devices/${station.id}/pair`, {
    pairCode: station.pairCode,
  })
  const { id: connectionId } = await admin.post<Id>(root + '/connections', {
    engine: 'codex',
    provider: 'synthetic',
    auth: 'local',
    models: ['default'],
    share: true,
    slots,
  })
  await admin.post(root + '/runners', { runnerId: station.id })
  async function agent(name: string) {
    const { agentId } = await admin.post<{ agentId: string }>(root + '/agents', {
      runnerId: station.id,
      manualProfile: name,
      connectionId,
      model: 'default',
      name,
    })
    const { id: bindingId } = await admin.post<Id>(root + '/bindings', { agentId, runnerId: station.id, projectId })
    return { agentId, bindingId, credential }
  }
  const lead = await agent('Lead'),
    left = await agent('Left'),
    right = await agent('Right')
  await device.post(`/devices/${station.id}/report`, {
    credential,
    engines: ['codex'],
    modes: ['scratch'],
    isolated: true,
    accepting: true,
    tools: [],
    slots,
    os: 'synthetic',
    arch: 'synthetic',
    approved: [lead.bindingId, left.bindingId, right.bindingId],
  })
  await admin.v2('PUT', root + '/budget', { dailyRuns: 4, slots })
  const ref = '/issues/' + issue.id
  await self.post(ref + '/accept', { version: issue.version })
  const { id: primaryId } = await self.post<Run>(ref + '/start', lead)
  const flow = await self.post<{ state: string }>(path + '/flow', {
    primaryId,
    stages: [{ agentIds: [left.agentId, right.agentId], confirm: true }],
  })
  assert.equal(flow.state, 'confirm')
  const start = (route: typeof left) => self.post<Run>(ref + '/start', { ...route, primaryId })
  await assert.rejects(start(left), { status: 403 })
  const confirmation = path + '/flow/' + primaryId + '/confirm'
  await assert.rejects(self.post(confirmation, { stage: 0, reason: 'denied' }), { status: 403 })
  await admin.post(confirmation, { stage: 0, reason: 'public probe' })
  const helpers = await Promise.all([start(left), start(right)])
  assert.notEqual(helpers[0].data?.worktreeId, helpers[1].data?.worktreeId)
  for (const helper of helpers) {
    await self.post(`/runs/${helper.id}/finish`, { credential, summary: 'Checked', artifacts: [helper.id + '.diff'] })
    await self.post(`/runs/${primaryId}/reconcile`, {
      credential,
      helperId: helper.id,
      decision: 'accepted',
      reason: 'Distinct changes',
    })
  }
  await until((v) => v.flows.some((f) => f.primaryId === primaryId && f.state === 'complete' && f.results.length === 2))
  await self.post(`/runs/${primaryId}/finish`, { credential, summary: 'Reviewed helpers' })
  await policy(4)
  const createWake = await wake('urgent')
  await until((v) => v.wakes.some((w) => w.id === createWake.id && w.state === 'ready'))
  await assert.rejects(
    self.post(path + '/respond', {
      wakeId: createWake.id,
      action: { type: 'create', title: 'Exceeds budget', additionalTitles: ['Another task'], reason: 'Synthetic' },
    }),
    { code: 'DAILY_LIMIT' },
  )
  const created = await self.post<{ issueId: string }>(path + '/respond', {
    wakeId: createWake.id,
    action: { type: 'create', title: 'Derived ' + randomUUID(), reason: 'Test bounded creation' },
  })
  assert.equal((await admin.get<Issue>('/issues/' + created.issueId)).parentId, issue.id)
  await policy(3)
  const peer = await admin.post<Bot>('/bots', {
    name: 'Peer',
    username: 'peer-' + randomUUID().slice(0, 8),
    state: 'active',
  })
  const { token } = await admin.post<{ token: string }>(`/bots/${peer.id}/token`, { days: 1 })
  const other = new Client({ version: 'v2', workspace: admin.workspace!, baseUrl: admin.baseUrl, token })
  const chat = await admin.post<Id>('/conversations', { participantIds: [bot.id, peer.id], projectId })
  const send = (client: Client, target: string) =>
    client.post(`/conversations/${chat.id}/messages`, { text: 'Check status', mentionIds: [target] })
  const seen = new Set<string>()
  for (let i = 0; i < 4; i++) {
    const incoming = i % 2 === 1
    const recipient = incoming ? bot : peer
    await send(incoming ? other : self, recipient.id)
    let received: Overview['wakes'][number] | undefined
    for (let n = 0; n < 40 && !received; n++) {
      await wait(300)
      received = (await admin.get<Overview>(`/bots/${recipient.id}/activity?projectId=${projectId}`)).wakes.find(
        (w) => w.source === 'chat' && !seen.has(w.id) && w.state !== 'queued',
      )
    }
    assert(received)
    seen.add(received.id)
    if (i < 3) {
      assert.equal(received.state, 'ready')
      continue
    }
    assert.equal(received.state, 'paused')
    assert.equal(received.reason, 'no-progress')
    const resume = path + '/chains/' + received.chainId + '/resume'
    await assert.rejects(self.post(resume, { reason: 'self' }), { code: 'HUMAN_ADMIN_REQUIRED' })
    await admin.post(resume, { reason: 'Reviewed conversation' })
    assert.equal((await view(self)).wakes.find((w) => w.id === received?.id)?.state, 'ready')
    await self.post(path + '/respond', { wakeId: received.id, action: { type: 'ack' } })
  }
  await policy(1)
  assert(!(await view()).wakes.some((w) => w.issueId === historical))
  return { historical, scheduleId: schedule.id, wakeId: urgent.id, primaryId, helpers: helpers.map((r) => r.id) }
}
