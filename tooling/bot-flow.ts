import { verify as home } from './bot-home.ts'
import { verify as routing } from './bot-routing.ts'
import { sync } from './bot-sync.ts'
import { verify as delivery } from './bot-delivery.ts'
import { verify as dispatch } from './bot-dispatch.ts'
import { verify as chat } from './bot-chat.ts'
import { verify as memory } from './bot-memory.ts'
import { verify as activity } from './bot-activity.ts'
import { verify as pending } from './bot-pending.ts'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { connect } from '../apps/mcp/client.ts'
import {
  Client,
  type AutomationSettings,
  type Bot,
  type Issue,
  type Project,
  type Workspace,
} from '../packages/sdk/index.ts'
import { baseUrl, human } from './fixture.ts'

export async function setup() {
  const owner = await human('Alice')
  const workspace = await owner.post<Workspace>('/workspaces', { name: 'Koi Studio' }, undefined, 'v2')
  assert.equal(workspace.botModel, true)
  const { token } = await owner.post<{ token: string }>('/tokens', {}, workspace.id, 'v2')
  const admin = new Client({ baseUrl, token, workspace: workspace.id, version: 'v2' })
  const project = await admin.post<Project>('/projects', { key: 'WEB', name: '研发协作' })
  return { admin, workspace, owner, project }
}
export async function delegate(admin: Client, bot: Bot) {
  const { token } = await admin.post<{ token: string }>(`/bots/${bot.id}/token`, { days: 1 })
  return new Client({ baseUrl, token, workspace: admin.workspace!, version: 'v2' })
}
async function probe() {
  const { admin, project, workspace } = await setup()
  await assert.rejects(admin.get('/upgrade/plan?target=bot-model'), { code: 'BOT_ALREADY_ENABLED' })
  const legacy = new Client({ baseUrl, token: admin.token!, workspace: workspace.id })
  await assert.rejects(legacy.post('/agents', { name: 'legacy' }), { code: 'LEGACY_WRITE_DISABLED' })
  const draft = { name: 'Atlas', username: 'AtLas', template: 'engineer' }
  const create = (username: string) => admin.post<Bot>('/bots', { ...draft, username })
  await assert.rejects(create('Admin'), { code: 'USERNAME_RESERVED' })
  const b = await admin.post<Bot>('/bots', draft, 'new')
  assert.deepEqual(await admin.post('/bots', draft, 'new'), b)
  assert.equal(b.username, 'atlas')
  assert.equal(b.state, 'draft')
  const assign = (assigneeId: string) =>
    admin.post<Issue>('/issues', { projectId: project.id, title: '验证导入后的权限', assigneeId })
  const deny = (assigneeId: string) => assert.rejects(assign(assigneeId), { code: 'INVALID_ASSIGNEE' })
  await deny(b.id)
  const { bot: automation } = await admin.get<AutomationSettings>('/automation/settings?projectId=' + project.id)
  await deny(automation.id)
  const path = '/bots/' + b.id
  const change = (version: number, patch: object) => admin.patch<Bot>(path, { version, ...patch })
  await assert.rejects(change(1, { maintainerIds: [] }), { code: 'ACTIVE_MAINTAINER_REQUIRED' })
  const active = await change(1, { state: 'active', username: 'atlas-dev' })
  await assert.rejects(change(1, { state: 'suspended' }), { code: 'BOT_VERSION_CONFLICT' })
  await assert.rejects(admin.patch('/profile/username', { username: 'ATLAS-DEV' }), { code: 'USERNAME_UNAVAILABLE' })
  await assert.rejects(create('atlas'), { code: 'USERNAME_UNAVAILABLE' })
  const other = await setup()
  await assert.rejects(other.admin.get(path), { code: 'BOT_NOT_FOUND' })
  await other.admin.post('/bots', draft)
  await assert.rejects(
    other.admin.post('/issues', { projectId: other.project.id, title: 'foreign', assigneeId: b.id }),
    { code: 'INVALID_ASSIGNEE' },
  )
  const issue = await assign(b.id)
  assert.equal(issue.assignment, 'pending')
  const self = await delegate(admin, active)
  const env = {
    ...process.env,
    API_URL: baseUrl,
    API_TOKEN: self.token,
    WORKSPACE_ID: admin.workspace,
    KOI_API_VERSION: 'v2',
  }
  const read = JSON.parse(
    execFileSync(process.execPath, ['dist/cli.js', 'bot', 'list', '--json'], { encoding: 'utf8', env }),
  )
  assert.deepEqual(
    read.items.find((x: Bot) => x.id === active.id),
    active,
  )
  const mcp = await connect(env)
  try {
    const result = await mcp.callTool({ name: 'issue_accept', arguments: { ref: issue.key, version: issue.version } })
    assert.equal((result.structuredContent as Issue).assignment, 'accepted')
  } finally {
    await mcp.close()
  }
  const accepted = await admin.get<Issue>('/issues/' + issue.key)
  assert.equal(accepted.assignment, 'accepted')
  await assert.rejects(
    self.post(`/issues/${issue.key}/handoffs`, { toId: automation.id, summary: '拒绝自动化身份接手' }),
    { code: 'MEMBER_INELIGIBLE' },
  )
  await assert.rejects(self.post(`/issues/${issue.key}/start`, {}), { code: 'NO_CONFIGURATION' })
  await assert.rejects(change(2, { state: 'archived' }), { code: 'BOT_HAS_RESPONSIBILITIES' })
  await change(2, { state: 'suspended' })
  await assert.rejects(self.get('/bots'), { status: 401 })
  const bot = await change(3, { state: 'active' })
  const restored = await delegate(admin, bot)
  assert.equal((await restored.get<Issue>('/issues/' + issue.key)).assigneeId, bot.id)
  console.log(
    JSON.stringify({
      slice: 'B1',
      botId: b.id,
      workspace: workspace.id,
      issue: issue.key,
      assignment: accepted.assignment,
      entries: ['REST', 'CLI', 'MCP'],
      denied: ['reserved', 'draft', 'automation', 'alias', 'tenant', 'no-config', 'archive', 'revoked'],
    }),
  )
}
if (import.meta.main) {
  await probe()
  const { admin, project } = await setup()
  const bot = await admin.post<Bot>('/bots', { name: 'Atlas', username: 'atlas', state: 'active' })
  const self = await delegate(admin, bot)
  await home(admin, bot, self, project)
  console.log('B2: Home version, conflict, approval and rollback')
  await sync(admin, bot)
  const start = await routing(admin, bot, self, project)
  await assert.rejects(
    admin.post('/issues', { projectId: project.id, title: 'Not an actor', assigneeId: start.agentId }),
    { code: 'INVALID_ASSIGNEE' },
  )
  console.log('B3: Device proof, routing, isolation, revocation and budget')
  await dispatch(admin, bot, self, project, start)
  console.log(JSON.stringify({ slice: 'B4', ...(await delivery(admin, bot, self, project, start)) }))
  await chat(admin, bot, self, project)
  console.log('B5: Conversation, resume, conversion and permissions')
  const fresh = async (name: string) => {
    const bot = await admin.post<Bot>('/bots', { name, username: name, state: 'active' })
    return [admin, bot, await delegate(admin, bot), project] as const
  }
  await memory(...(await fresh('Orion')))
  console.log('B6: Memory privacy, context and skills')
  console.log(JSON.stringify({ slice: 'B7', ...(await activity(...(await fresh('Lyra')))) }))
  await pending(...(await fresh('Nova')))
}
