import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { Library, Manifest, Ref } from '../packages/operations/memory.ts'
import type { Bot, Client, Issue, Project } from '../packages/sdk/index.ts'

export async function verify(admin: Client, bot: Bot, self: Client, project: Project) {
  const base = `/bots/${bot.id}`
  const root = base + '/memory'
  const projectId = project.id
  const other = await admin.v2<Project>('POST', '/projects', {
    key: 'M' + randomUUID().slice(0, 8),
    name: 'Memory isolation',
  })
  const task = (projectId: string, title: string) =>
    admin.v2<Issue>('POST', '/issues', { projectId, title, assigneeId: bot.id })
  const first = await task(projectId, 'Verify sorting')
  const second = await task(projectId, 'Verify sorting again')
  const third = await task(other.id, 'Independent project')
  const add = (client: Client, content: string, extra: object = {}, key?: string) =>
    client.v2<Ref>('POST', root, { projectId, content, kind: 'fact', visibility: 'bot', ...extra }, key)
  const change = (ref: Ref, action: string, extra: object = {}, client = admin) =>
    client.v2<Ref>('PATCH', `${root}/${ref.id}`, { projectId, version: ref.version, action, ...extra })
  const list = (client: Client, params = '', project = projectId) =>
    client.v2<Library>('GET', `${root}?projectId=${project}${params}`)
  const history = (client: Client, ref: Ref) =>
    client.v2<{ items: { version: number }[] }>('GET', `${root}/${ref.id}/history?projectId=${projectId}`)
  const preview = (issue = first, params = '') =>
    self.v2<Manifest>('GET', `${root}/context?projectId=${issue.projectId}&issueId=${issue.id}${params}`)
  const loaded = async (ref: Ref) =>
    (await preview()).memories.some((m) => m.id === ref.id && m.version === ref.version)
  const key = randomUUID()
  const candidate = await add(self, '稳定排序 Stable order', { issueId: first.id }, key)
  assert.deepEqual(Object.keys(candidate).sort(), ['id', 'version'])
  assert.deepEqual(await add(self, '稳定排序 Stable order', { issueId: first.id }, key), candidate)
  assert(!(await loaded(candidate)))
  await assert.rejects(change(candidate, 'confirm', {}, self), { code: 'MEMORY_ADMIN_REQUIRED' })
  await assert.rejects(add(admin, 'password: synthetic'), { code: 'MEMORY_SENSITIVE' })
  await assert.rejects(add(self, 'foreign source', { issueId: third.id }), { code: 'ISSUE_NOT_FOUND' })
  const personal = await change(await add(admin, 'Private note', { visibility: 'private' }), 'confirm')
  await assert.rejects(history(self, personal), { code: 'MEMORY_NOT_FOUND' })
  assert(!(await list(self, '&view=all')).items.some((m) => m.id === personal.id))
  assert(!(await loaded(personal)))
  const active = await change(candidate, 'confirm')
  await assert.rejects(change(candidate, 'confirm'), { code: 'MEMORY_VERSION_CONFLICT' })
  assert(await loaded(active))
  for (const q of ['排序', 'STABLE'])
    assert((await list(self, '&q=' + encodeURIComponent(q))).items.some((m) => m.id === active.id))
  const foreign = await change(await add(self, 'Project B', { projectId: other.id }), 'confirm', {
    projectId: other.id,
  })
  assert((await preview(third)).memories.some((m) => m.id === foreign.id))
  assert(!(await loaded(foreign)))
  assert(!(await list(self, '', other.id)).items.some((m) => m.id === active.id))
  const role = (role: string) => admin.v2('POST', `/projects/${other.id}/roles`, { actorId: bot.id, role })
  await role('none')
  await assert.rejects(list(self, '', other.id), { code: 'PROJECT_NOT_FOUND' })
  await assert.rejects(list(admin, '', other.id), { code: 'MEMORY_PROJECT_DENIED' })
  await role('member')
  assert((await preview(third)).memories.some((m) => m.id === foreign.id))
  await assert.rejects(preview(first, '&budget=1'), { code: 'CONTEXT_BUDGET_EXCEEDED' })
  const corrected = await change(active, 'correct', { content: '按时间优先' })
  assert(!(await preview()).memories.some((m) => m.id === active.id))
  const pinned = await change(await change(corrected, 'confirm'), 'pin')
  assert(await loaded(pinned))
  const archived = await change(pinned, 'archive')
  assert(!(await loaded(archived)))
  const restored = await change(archived, 'restore', { restoreVersion: active.version })
  assert((await history(admin, restored)).items.length === restored.version)
  const reconfirmed = await change(restored, 'confirm')
  assert(await loaded(reconfirmed))
  const forgotten = await change(reconfirmed, 'forget')
  await assert.rejects(history(self, forgotten), { code: 'MEMORY_NOT_FOUND' })
  assert(!(await list(self, '&view=all')).items.some((m) => m.id === forgotten.id))
  assert(!(await loaded(forgotten)))
  await assert.rejects(change(forgotten, 'restore', { restoreVersion: 1 }), { code: 'MEMORY_FORGOTTEN' })
  await change(forgotten, 'erase')
  await assert.rejects(change(forgotten, 'restore', { restoreVersion: 1 }), { code: 'MEMORY_NOT_FOUND' })
  await assert.rejects(history(admin, active), { code: 'MEMORY_NOT_FOUND' })
  assert(!(await list(admin, '&view=all')).items.some((m) => m.id === active.id))
  const expired = await add(admin, 'Retired', { expiresAt: '2000-01-01T00:00:00Z' })
  await assert.rejects(change(expired, 'confirm'), { code: 'MEMORY_INACTIVE' })
  assert(!(await loaded(expired)))
  const method = await change(await add(self, 'Compare the sorted output', { kind: 'method' }), 'confirm')
  const propose = (ref: Ref, tools: string[] = [], extra: object = {}) =>
    self.v2<Ref>('POST', base + '/skills', { projectId, memoryId: ref.id, memoryVersion: ref.version, tools, ...extra })
  const review = (ref: Ref, action: string, client = admin) =>
    client.v2('PATCH', `${base}/skills/${ref.id}`, { version: ref.version, action, projectId })
  const once = await change(method, 'verify', { issueId: first.id })
  await assert.rejects(propose(once), { code: 'SKILL_EVIDENCE_REQUIRED' })
  await assert.rejects(change(once, 'verify', { issueId: first.id }), { code: 'DUPLICATE_EVIDENCE' })
  const verified = await change(once, 'verify', { issueId: second.id })
  const organize = await admin.v2<{ items: { id: string; skillCandidate: boolean }[] }>(
    'GET',
    `${root}/organize?projectId=${projectId}`,
  )
  assert(organize.items.some((m) => m.id === method.id && m.skillCandidate))
  await assert.rejects(propose(verified, ['shell']), { code: 'SKILL_TOOL_DENIED' })
  const v1 = await propose(verified, ['issue.read'])
  const conn = await admin.v2<{ id: string }>('POST', base + '/connections', {
    engine: 'codex',
    provider: 'synthetic',
    auth: 'local',
    models: ['default'],
  })
  const device = await admin.post<{ id: string }>('/devices', { name: 'Memory fixture', purpose: 'personal' })
  await admin.post(base + '/runners', { runnerId: device.id })
  const agent = await admin.v2<{ agentId: string }>('POST', base + '/agents', {
    runnerId: device.id,
    connectionId: conn.id,
    model: 'default',
    name: 'Memory probe',
    skills: [v1.id],
  })
  const selected = async () => (await preview(first, '&agentId=' + agent.agentId)).skills.filter((s) => s.id === v1.id)
  await assert.rejects(review(v1, 'approve', self), { code: 'SKILL_INDEPENDENCE_REQUIRED' })
  await assert.rejects(review(v1, 'install'), { code: 'SKILL_STATE_CONFLICT' })
  await review(v1, 'approve')
  await assert.rejects(review(v1, 'install'), { code: 'SKILL_STATE_CONFLICT' })
  await review(v1, 'validate')
  assert.deepEqual(await selected(), [])
  await review(v1, 'install')
  assert.deepEqual(await selected(), [])
  await admin.v2('PATCH', `${base}/agents/${agent.agentId}`, { version: 1, tools: ['issue.read'] })
  assert.deepEqual(await selected(), [v1])
  const v2 = await propose(verified, [], { skillId: v1.id, baseVersion: v1.version })
  assert.deepEqual(await selected(), [v1])
  for (const action of ['approve', 'validate', 'install']) await review(v2, action)
  assert.deepEqual(await selected(), [v2])
  await review(v2, 'disable')
  assert.deepEqual(await selected(), [])
  await review(v1, 'rollback')
  assert.deepEqual(await selected(), [v1])
  await change(verified, 'erase')
  assert.deepEqual(await selected(), [])
  assert(!(await list(admin)).skills.some((s) => s.id === v1.id))
  await admin.v2('PATCH', `${base}/agents/${agent.agentId}`, { version: 2, enabled: false })
}
