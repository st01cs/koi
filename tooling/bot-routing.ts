import assert from 'node:assert/strict'
import { Client, type Bot, type Project, type Page } from '../packages/sdk/index.ts'

type Agent = { agentId: string; version: number; config: { name: string; priority: number; enabled: boolean } }
type Candidate = { agentId: string; bindingId: string; configVersion: number; reason: string | null }
type Preview = { selected: Candidate | null; items: Candidate[] }
type Id = { id: string }

export async function verify(admin: Client, bot: Bot, self: Client, project?: Project) {
  const target = project ?? (await admin.v2<Page<Project>>('GET', '/projects')).items[0]
  assert(target)
  const root = `/bots/${bot.id}`
  const preview = (query = '') => self.v2<Preview>('GET', `${root}/route?projectId=${target.id}${query}`)
  assert.equal((await preview()).selected, null)
  await assert.rejects(self.v2('POST', '/devices', { name: 'forbidden', purpose: 'personal' }), { status: 403 })
  const device = await admin.v2<Id & { pairCode: string }>('POST', '/devices', {
    name: 'Synthetic station',
    purpose: 'dedicated',
    trust: 1,
  })
  const path = '/devices/' + device.id
  const runner = new Client({ version: 'v2', baseUrl: admin.baseUrl, workspace: admin.workspace! })
  const pair = (pairCode: string) => runner.v2<{ credential: string }>('POST', path + '/pair', { pairCode })
  const old = await pair(device.pairCode)
  await assert.rejects(pair(device.pairCode), { code: 'PAIR_DENIED' })
  const asBot = new Client({
    version: 'v2',
    baseUrl: admin.baseUrl,
    workspace: admin.workspace!,
    token: old.credential,
  })
  await assert.rejects(asBot.v2('GET', '/bots'), { status: 401 })
  const rotation = await admin.v2<{ pairCode: string }>('PATCH', path, { action: 'rotate' })
  const { credential } = await pair(rotation.pairCode)
  const connection = await admin.v2<Id>('POST', root + '/connections', {
    engine: 'codex',
    provider: 'synthetic',
    auth: 'local',
    models: ['default'],
  })
  await admin.post(root + '/runners', { runnerId: device.id })
  const config = { runnerId: device.id, connectionId: connection.id, model: 'default', name: 'Builder', priority: 10 }
  const { agentId } = await admin.v2<Agent>('POST', root + '/agents', config)
  const fallback = await admin.v2<Agent>('POST', root + '/agents', {
    ...config,
    manualProfile: 'secondary',
    name: 'Assistant',
    priority: 0,
  })
  const change = (version: number, patch: object) =>
    admin.v2<Agent>('PATCH', root + '/agents/' + agentId, { version, ...patch })
  assert.equal((await change(1, { enabled: false })).config.enabled, false)
  await assert.rejects(change(1, { enabled: true }), { code: 'CONFIG_VERSION_CONFLICT' })
  const restored = await change(2, { restoreVersion: 1 })
  assert.equal(restored.version, 3)
  assert.equal(restored.config.priority, 10)
  assert.equal(restored.config.enabled, true)
  assert.equal((await preview()).items.find((i) => i.agentId === agentId)?.reason, 'NO_BINDING')
  const args = { runnerId: device.id, projectId: target.id, agentId }
  const { id: bindingId } = await admin.v2<Id>('POST', root + '/bindings', args)
  await assert.rejects(admin.v2('POST', root + '/bindings', { ...args, agentId: fallback.agentId }), {
    code: 'ACCOUNT_PRIVATE',
  })
  const report = (patch: object = {}) =>
    runner.v2('POST', path + '/report', {
      credential,
      engines: ['codex'],
      modes: ['scratch'],
      isolated: true,
      accepting: true,
      tools: [],
      slots: 1,
      os: 'synthetic',
      arch: 'synthetic',
      approved: [bindingId],
      ...patch,
    })
  await assert.rejects(report({ credential: old.credential }), { code: 'DEVICE_DENIED' })
  const reason = async () => (await preview()).items.find((i) => i.bindingId === bindingId)?.reason
  await report({ accepting: false })
  assert.equal(await reason(), 'DEVICE_REFUSED')
  await report({ isolated: false })
  assert.equal(await reason(), 'ISOLATION_REQUIRED')
  await report()
  await admin.v2('PUT', root + '/budget', { dailyRuns: 0, slots: 1 })
  assert.equal(await reason(), 'BUDGET_EXHAUSTED')
  await admin.v2('PUT', root + '/budget', { dailyRuns: 100, slots: 1 })
  await admin.v2('PATCH', root + '/bindings/' + bindingId, { state: 'paused' })
  assert.equal(await reason(), 'BINDING_UNAVAILABLE')
  await admin.v2('PATCH', root + '/bindings/' + bindingId, { state: 'active' })
  await admin.v2('PATCH', root + '/connections/' + connection.id, { state: 'expired' })
  assert.equal(await reason(), 'CONNECTION_UNAVAILABLE')
  await admin.v2('PATCH', root + '/connections/' + connection.id, { state: 'active' })
  assert.equal((await preview('&mode=Required&agentId=' + fallback.agentId)).selected, null)
  assert.equal((await preview('&mode=Preferred&agentId=' + fallback.agentId)).selected?.agentId, agentId)
  const auto = await preview()
  assert.equal(auto.selected?.configVersion, 3)
  assert.deepEqual(await preview(), auto)
  for (const path of [root + '/routing', '/devices']) {
    const json = JSON.stringify(await admin.v2('GET', path))
    assert(![credential, old.credential, device.pairCode, rotation.pairCode].some((value) => json.includes(value)))
  }
  return { agentId, bindingId, credential }
}
