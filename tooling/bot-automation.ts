import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { connect } from '../apps/mcp/client.ts'
import {
  Client,
  type AutomationSettings,
  type Issue,
  type Page,
  type Project,
  type RecordItem,
} from '../packages/sdk/index.ts'
import { setup } from './bot-flow.ts'
import { baseUrl, human } from './fixture.ts'
import { screenshotPath } from './screenshots.ts'

const { admin, owner, workspace, project } = await setup()
const projectId = project.id
const endpoint = '/automation/settings?projectId=' + projectId
const settings = () => admin.get<AutomationSettings>(endpoint)
const initial = await settings()
const { bot } = initial
assert.equal(bot.username, 'automation')
assert.equal(bot.role, 'member')
assert.equal(initial.version, 0)
assert.equal(initial.allowed.length, 8)
for (const path of ['/bots', '/actors', '/members']) {
  const list = await admin.get<Page<{ id: string }>>(path)
  assert.equal(list.total, path === '/bots' ? 0 : 1)
  assert(!list.items.some((i) => i.id === bot.id))
}
const root = '/bots/' + bot.id
const denied = (request: Promise<unknown>, code: string) => assert.rejects(request, { code })
await denied(admin.get(root), 'BOT_NOT_FOUND')
await denied(admin.post(root + '/token', {}), 'BOT_NOT_FOUND')
await denied(admin.post('/bots', { name: 'Copy', username: 'copy', cloneFrom: bot.id }), 'BOT_NOT_FOUND')
await denied(admin.post(`/projects/${projectId}/roles`, { actorId: bot.id, role: 'member' }), 'INVALID_MEMBER')
const rule = { projectId, name: '新工单跟进', trigger: 'issue.created', action: 'comment', value: '已进入处理队列' }
await denied(admin.post('/automations', { ...rule, action: 'assign', targetId: bot.id }), 'INELIGIBLE_ACTOR')
const other = await setup()
await denied(other.admin.get(endpoint), 'PROJECT_NOT_FOUND')
const user = await human('Bob')
await admin.post('/members', { email: user.email, role: 'member' })
const { token } = await user.post<{ token: string }>('/tokens', {}, workspace.id, 'v2')
const member = new Client({ baseUrl, token, workspace: workspace.id, version: 'v2' })
assert.deepEqual(await member.get(endpoint), initial)
const permissions = '/automation/permissions'
const block = { projectId, version: 0, allowed: [], reason: '暂停规则写入' }
const pause = { paused: true, reason: '检查权限' }
for (const [path, input] of [
  [permissions, block],
  ['/automations', rule],
  ['/automation/control', pause],
] as const)
  await denied(member.post(path, input), 'FORBIDDEN')
await denied(admin.post(permissions, { ...block, allowed: ['admin'] }), 'INVALID_INPUT')
await denied(admin.post(permissions, { ...block, allowed: ['comment', 'comment'] }), 'DUPLICATE_ACTION')
const second = await admin.post<Project>('/projects', { key: 'APP', name: '移动应用' })
const history = async () =>
  (
    await admin.get<
      Page<{ id: string; status: string; issueId: string; actorId: string; initiatorId: string; error: string | null }>
    >('/automations/history?projectId=' + projectId)
  ).items
async function until(test: () => Promise<boolean>) {
  for (let i = 0; i < 80; i++) {
    if (await test()) return
    await delay(200)
  }
  throw new Error('Automation state timeout')
}
const env = {
  ...process.env,
  API_URL: baseUrl,
  API_TOKEN: admin.token,
  WORKSPACE_ID: admin.workspace,
  KOI_API_VERSION: 'v2',
}
const cli = (...args: string[]) =>
  JSON.parse(execFileSync(process.execPath, ['dist/cli.js', ...args, '--json'], { encoding: 'utf8', env }))
assert.deepEqual(cli('bot', 'list'), { items: [], total: 0 })
const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {})
let phase = 'directory'
try {
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 1050 } })
  page.setDefaultTimeout(7500)
  const id = (s: string) => page.getByTestId(s)
  const shot = async (name: string) => page.screenshot({ path: screenshotPath('bot-' + name), animations: 'disabled' })
  await page.goto(baseUrl)
  await page.locator('[name=email]').fill(owner.email)
  await page.locator('[name=password]').fill(owner.password)
  await id('auth-submit').click()
  await id('nav-bots').click()
  await id('bot-list').waitFor()
  for (const layout of ['table', 'cards']) {
    assert.equal(await id('bot-list').getAttribute('data-layout'), layout)
    assert.equal(await page.locator('[data-testid^="bot-row-"]').count(), 0)
    await id('bot-layout').click()
  }
  await page.goto(`${baseUrl}/?space=${workspace.id}&project=${projectId}&view=settings`)
  await id('tab-automation').click()
  phase = 'create'
  await id('automation-actor').getByText('@automation').waitFor()
  await id('rule-name').fill(rule.name)
  await id('rule-action').selectOption(rule.action)
  await page.locator('#rule-value').fill(rule.value)
  await id('rule-create').click()
  const card = page.locator('.o-card').filter({ hasText: rule.name })
  await card.getByText('已启用').waitFor()
  const rules = await admin.get<Page<{ id: string }>>('/automations')
  assert.equal(rules.total, 1)
  const ruleId = rules.items[0]!.id
  phase = 'pause'
  const workspaceButton = (label: string) =>
    page.locator('.o-card').filter({ hasText: '整个工作空间' }).getByRole('button', { name: label })
  page.on('dialog', (d) => void d.accept('维护窗口'))
  await workspaceButton('暂停自动化').click()
  await id('automation-effective').getByText('已暂停').waitFor()
  const issue = await member.post<Issue>('/issues', { projectId, title: '检查项目规则的权限' })
  const comments = async () => (await admin.get<Page<RecordItem>>('/records?kind=comment&issueId=' + issue.id)).items
  phase = 'revoke'
  await id('permission-comment').uncheck()
  await id('permission-reason').fill(block.reason)
  await id('permission-save').click()
  await card.getByText('动作未授权').waitFor()
  const revoked = await settings()
  assert.equal(revoked.version, 1)
  assert(!revoked.allowed.includes('comment'))
  assert.equal((await admin.get<AutomationSettings>('/automation/settings?projectId=' + second.id)).allowed.length, 8)
  await denied(admin.post(permissions, block), 'AUTOMATION_VERSION_CONFLICT')
  await denied(admin.post('/automations', rule), 'AUTOMATION_ACTION_DENIED')
  assert.equal((await comments()).length, 0)
  await shot('automation')
  phase = 'resume'
  await admin.post('/automation/control', { ...pause, projectId })
  await workspaceButton('恢复自动化').click()
  await workspaceButton('暂停自动化').waitFor()
  assert(await id('automation-effective').getByText('已暂停').isVisible())
  await admin.post('/automation/control', { ...pause, paused: false, projectId })
  await until(async () => (await history())[0]?.status === 'failed')
  const [attempt] = await history()
  assert.equal(attempt!.error, 'AUTOMATION_ACTION_DENIED')
  assert.equal(attempt!.actorId, bot.id)
  assert.equal(attempt!.initiatorId, user.actor.id)
  assert.equal((await comments()).length, 0)
  const retry = `/automations/history/${attempt!.id}/retry`
  await denied(admin.post(retry, {}), 'AUTOMATION_ACTION_DENIED')
  phase = 'restore'
  const mcp = await connect(env, undefined, true)
  try {
    const read = await mcp.callTool({ name: 'automation_settings', arguments: { projectId } })
    assert.deepEqual(read.structuredContent, revoked)
    const bots = await mcp.callTool({ name: 'bot_list', arguments: {} })
    assert.deepEqual(bots.structuredContent, { items: [], total: 0 })
  } finally {
    await mcp.close()
  }
  const update = { projectId, version: 1, allowed: ['comment'], reason: '仅恢复评论' }
  const restored = await admin.post<AutomationSettings>(permissions, update, 'restore-comments')
  assert.deepEqual(await admin.post(permissions, update, 'restore-comments'), restored)
  assert.deepEqual(cli('automation', 'settings', '--input', JSON.stringify({ projectId })), restored)
  assert.equal(restored.version, 2)
  await page.goto(`${baseUrl}/?space=${workspace.id}&project=${projectId}&view=automation`)
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await until(async () => (await history())[0]?.status === 'succeeded')
  await denied(admin.post(retry, {}), 'NOT_FOUND')
  const rows = await comments()
  assert.equal(rows.length, 1)
  assert.equal(rows[0]!.actorId, bot.id)
  assert.equal(rows[0]!.managedActor, bot.username)
  assert.equal(rows[0]!.data.body, rule.value)
  assert.equal((await admin.get<Page<unknown>>('/automations/history?projectId=' + second.id)).total, 0)
  const events = await admin.get<Page<{ action: string }>>('/events')
  assert.equal(events.items.filter((e) => e.action === 'automation.permissions.changed').length, 2)
  phase = 'history'
  await id('ops-refresh').click()
  await page.getByText('成功', { exact: true }).waitFor()
  await page.locator('.ops').evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await shot('automation-history')
  await card.getByRole('button', { name: '禁用' }).click()
  await card.getByText('已禁用').waitFor()
  await card.getByRole('button', { name: '启用' }).click()
  await card.getByText('已启用').waitFor()
  assert.equal((await admin.get<Page<{ version: number }>>('/automations')).items[0]!.version, 3)
  phase = 'revise'
  const revisedName = '跟进新建事项'
  await card.getByRole('button', { name: '编辑' }).click()
  assert.equal(await page.locator('#rule-value').inputValue(), rule.value)
  await id('rule-name').fill(revisedName)
  await id('rule-save').click()
  const revised = page.locator('.o-card').filter({ hasText: revisedName })
  await revised.getByText('已启用').waitFor()
  const archive = `/automations/${ruleId}/archive`
  await denied(member.post(archive, { version: 4, reason: '关闭' }), 'FORBIDDEN')
  await denied(admin.post(archive, { version: 3, reason: '关闭' }), 'AUTOMATION_VERSION_CONFLICT')
  await denied(
    admin.post(`/automations/${ruleId}/revise`, {
      version: 4,
      name: '未授权',
      trigger: rule.trigger,
      action: 'title',
      value: '禁止修改',
    }),
    'AUTOMATION_ACTION_DENIED',
  )
  phase = 'archive'
  await revised.getByRole('button', { name: '归档规则' }).click()
  await page.getByText('已归档规则', { exact: false }).click()
  await page.getByText(`${revisedName} · v5`).waitFor()
  await denied(admin.patch(`/automations/${ruleId}`, { enabled: true }), 'NOT_FOUND')
  await page.reload()
  await page.locator('.o-line').getByText(rule.name, { exact: true }).waitFor()
  assert.equal((await history()).length, 1)
  assert.equal((await comments()).length, 1)
  phase = 'read only'
  const reader = await browser.newPage({ locale: 'zh-CN' })
  reader.setDefaultTimeout(7500)
  await reader.goto(baseUrl)
  await reader.locator('[name=email]').fill(user.email)
  await reader.locator('[name=password]').fill(user.password)
  await reader.getByTestId('auth-submit').click()
  await reader.getByTestId('nav-bots').waitFor()
  await reader.goto(`${baseUrl}/?space=${workspace.id}&project=${projectId}&view=automation`)
  await reader.locator('.o-line').getByText(rule.name, { exact: true }).waitFor()
  assert(await reader.getByTestId('permission-comment').isDisabled())
  assert.equal(await reader.getByTestId('permission-save').count(), 0)
  assert.equal(await reader.getByTestId('rule-create').count(), 0)
  assert.equal(await reader.getByRole('button', { name: '暂停自动化' }).count(), 0)
  console.log(
    JSON.stringify({
      archivedVersion: 5,
      memberReadOnly: true,
      actorId: bot.id,
      ruleId,
      history: attempt!.id,
      denied: attempt!.error,
      retried: true,
      comments: rows.length,
      ordinaryBots: 0,
      version: restored.version,
    }),
  )
} catch (e) {
  throw new Error(`Automation ${phase}: ${e instanceof Error ? e.message.split('\n')[0] : 'failed'}`)
} finally {
  await browser.close()
}
