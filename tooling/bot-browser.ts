import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import type { Bot, Issue, Page, Pending, Run, RecordItem } from '../packages/sdk/index.ts'
import type { Home } from '../packages/operations/home.ts'
import { verify as routing } from './bot-routing.ts'
import { setup, delegate } from './bot-flow.ts'
import { screenshotPath } from './screenshots.ts'
import { baseUrl } from './fixture.ts'
const { admin, owner, workspace, project } = await setup()
const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {})
const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 960 } })
page.setDefaultTimeout(7500)
const id = (name: string) => page.getByTestId(name)
const shot = async (name: string) => {
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  await page.screenshot({ path: screenshotPath('bot-' + name), animations: 'disabled' })
  console.log('captured', name)
}
let phase = 'login'
try {
  await page.goto(baseUrl)
  await page.locator('[name=email]').fill(owner.email)
  await page.locator('[name=password]').fill(owner.password)
  await id('auth-submit').click()
  phase = 'create'
  await id('nav-bots').click()
  await id('bot-new').click()
  await id('bot-template').selectOption('engineer')
  await id('bot-name').fill('Atlas')
  await id('bot-username').fill('atlas')
  await id('bot-submit').click()
  await id('bot-enable').click()
  await page.locator('[data-testid="bot-status"][data-state="active"]').waitFor()
  const bot = (await admin.get<Page<Bot>>('/bots')).items.find((b) => b.username === 'atlas')!
  assert.equal(bot.state, 'active')
  assert.equal(bot.template, 'engineer')
  await shot('profile')
  phase = 'home'
  await id('bot-tab-home').click()
  await id('home-file-SOUL.md').click()
  const soul = '# Atlas · 工程师\n\n先检查任务依赖，再提交变更。\n\n## 交付\n- 附上测试记录\n- 等待独立评审'
  await id('home-editor').fill(soul)
  await id('home-save').click()
  await id('home-approve').click()
  await id('home-approve').waitFor({ state: 'hidden' })
  const file = (await admin.get<Home>(`/bots/${bot.id}/home`)).items.find((f) => f.path === 'SOUL.md')!
  assert.equal(file.content, soul)
  assert.equal(file.version, 2)
  await id('home-version').scrollIntoViewIfNeeded()
  await shot('home')
  phase = 'assign'
  await id('nav-board').click()
  await id('create-issue').click()
  await id('issue-title').fill('复核 Jira 导入的负责人映射')
  await id('create-assignee').selectOption(bot.id)
  await id('issue-submit').click()
  await page.getByText('复核 Jira 导入的负责人映射', { exact: true }).first().waitFor()
  const issue = (await admin.get<Page<Issue>>(`/issues?projectId=${project.id}`)).items[0]!
  assert.equal(issue.assigneeId, bot.id)
  assert.equal(issue.assignment, 'pending')
  assert.equal((await admin.get<Page<unknown>>('/runs?issueId=' + issue.id)).total, 0)
  await shot('board')
  phase = 'routing'
  const self = await delegate(admin, bot)
  const route = await routing(admin, bot, self, project)
  await self.post(`/issues/${issue.id}/accept`, {})
  const profile = `${baseUrl}/?space=${workspace.id}&project=${project.id}&view=bots&bot=${bot.id}`
  await page.goto(profile + '&botTab=routing')
  await id('routing-advanced').click()
  await id('routing-preview').waitFor()
  await id('routing-auth').selectOption('apiKey')
  const secretRef = crypto.randomUUID()
  await page.locator('[name=secretRef]').fill(secretRef)
  await page.locator('[name=provider]').fill('sample')
  await id('routing-connect').click()
  await page.getByText('sample · codex / default · apiKey · active', { exact: true }).waitFor()
  const snapshot = await admin.get<{ connections: { id: string; spec: { provider: string } }[] }>(
    `/bots/${bot.id}/routing`,
  )
  assert(!JSON.stringify(snapshot).includes(secretRef))
  const selected = snapshot.connections.find((c) => c.spec.provider === 'sample')!
  await page.locator('[name=connection]').selectOption(selected.id + '/default')
  await id('routing-agent-name').fill('审查助手')
  await page.locator('select[name=mode]').selectOption('worktree')
  await id('routing-agent-create').click()
  await page.locator('summary').filter({ hasText: '审查助手' }).waitFor()
  await page.reload()
  await id('routing-advanced').click()
  await id('routing-preview')
    .getByText(/审查助手/)
    .waitFor()
  await shot('routing')
  phase = 'chat'
  await id('bot-tab-chat').click()
  await id('chat-topic').fill('迁移复核')
  await id('chat-scope').check()
  await id('chat-open').click()
  const text = '请先核对负责人映射，再整理差异清单。'
  await id('chat-text').fill(text)
  await id('chat-send').click()
  await id('chat-messages').getByText(text).waitFor()
  const room = (await admin.get<Page<{ id: string }>>('/conversations')).items[0]!
  const thread = '/conversations/' + room.id + '/messages'
  assert.equal((await admin.get<Page<{ text: string }>>(thread)).items[0]!.text, text)
  await self.post(thread, { text: '收到。我会单列无法匹配的历史账号，等待确认。' })
  await id('chat-messages')
    .getByText(/单列无法匹配/)
    .waitFor()
  await shot('chat')
  await id('nav-messages').click()
  await id('messages-room-' + room.id).click()
  await id('messages-text').fill('请保留复核记录。')
  await id('messages-send').click()
  await id('messages-feed').getByText('请保留复核记录。').waitFor()
  assert((await self.get<Page<{ text: string }>>(thread)).items.some((m) => m.text === '请保留复核记录。'))
  await page.goto(profile)
  phase = 'memory'
  await id('bot-tab-memory').click()
  await id('memory-content').fill('复核导入时，将未匹配账号列入单独的确认清单。')
  await id('memory-add').click()
  await page.locator('[data-testid^="memory-confirm-"]').first().waitFor()
  const memoryPath = `/bots/${bot.id}/memory?projectId=${project.id}`
  const memory = (await admin.get<Page<{ id: string }>>(memoryPath + '&view=all')).items[0]!
  await id('memory-confirm-' + memory.id).click()
  await id('memory-pin-' + memory.id).waitFor()
  assert.equal((await self.get<Page<{ id: string }>>(memoryPath + '&view=active')).items[0]?.id, memory.id)
  await id('memory-item-' + memory.id).scrollIntoViewIfNeeded()
  await shot('memory')
  phase = 'activity'
  const schedule = await admin.post<{ id: string }>(`/bots/${bot.id}/activity/schedules`, {
    projectId: project.id,
    task: 'heartbeat',
    cadence: { type: 'interval', minutes: 30 },
    zone: 'Asia/Shanghai',
    dailyLimit: 1,
  })
  await id('bot-tab-activity').click()
  await id(`activity-now-${schedule.id}`).click()
  await id('activity-panel').getByText('检查记录', { exact: true }).click()
  const activity = await admin.get<{ checks: unknown[] }>(`/bots/${bot.id}/activity?projectId=${project.id}`)
  assert.equal(activity.checks.length, 1)
  await shot('activity')
  phase = 'approval'
  const run = await self.post<Run>(`/issues/${issue.id}/start`, route)
  const permission = await self.post<RecordItem>(`/runs/${run.id}/tool-request`, {
    credential: route.credential,
    toId: owner.actor.id,
    tool: 'inspect',
    target: 'mapping.csv',
    minutes: 10,
    risk: '只读 · 脱敏样例',
    reason: '复核导入后的历史负责人',
  })
  await page.goto(baseUrl)
  await id('my-work').waitFor()
  await id('guide-bot').click()
  await id('guide-next').click()
  await id('guide-skip').click()
  await page.reload()
  await id('guide-bot').click()
  assert.match(await id('guide-step').innerText(), /^2 /)
  await id('pending-' + permission.id).waitFor()
  await shot('pending')
  await page.setViewportSize({ width: 390, height: 844 })
  await id('mobile-inbox').click()
  await id('pending-' + permission.id).click()
  const approve = id('delivery-once-' + permission.id)
  await approve.scrollIntoViewIfNeeded()
  await shot('approval')
  await approve.click()
  await id('delivery-revoke-' + permission.id).waitFor()
  const records = await admin.get<Page<RecordItem>>(`/records?kind=tool_request&issueId=${issue.id}`)
  assert.equal(records.items.find((r) => r.id === permission.id)?.data.status, 'approved')
  assert(!(await admin.get<Page<Pending>>('/pending')).items.some((p) => p.id === permission.id))
  phase = 'issue thread'
  await page.goto(`${baseUrl}/?space=${workspace.id}&project=${project.id}&view=board&issue=${issue.id}`)
  const posts = id('issue-detail').getByRole('article')
  const question = '未匹配账号如何处理？'
  await id('comment-body').fill(question)
  await id('comment-submit').click()
  await posts.getByText(question, { exact: true }).waitFor()
  const submit = (summary: string) =>
    self.post<RecordItem>(`/runs/${run.id}/submit`, {
      credential: route.credential,
      summary,
      artifacts: ['mapping.csv'],
      evidence: ['check.txt'],
      limitations: '仅检查合成样本。',
    })
  const first = await submit('已整理未匹配的账号。')
  const firstResult = id(`thread-result-${first.id}`)
  await firstResult.getByText('待评审', { exact: false }).waitFor()
  await admin.post(`/submissions/${first.id}/review`, { decision: 'changes', comment: '请补充处理建议。' })
  const summary = '已核对负责人映射。\n未匹配的账号已单独列出，请管理员确认后再导入。'
  const submission = await submit(summary)
  await self.post(`/runs/${run.id}/finish`, { credential: route.credential, summary })
  const result = id(`thread-result-${submission.id}`)
  await result.getByText(summary, { exact: true }).waitFor()
  assert.match(await result.innerText(), /Atlas/)
  assert.match(await firstResult.innerText(), /需修改/)
  assert.match(await result.innerText(), /待评审/)
  assert.match(await result.innerText(), /仅检查合成样本/)
  await result.getByText('证据与成果物', { exact: false }).click()
  await result.getByText('mapping.csv', { exact: true }).waitFor()
  await result.getByText('check.txt', { exact: true }).waitFor()
  await result.scrollIntoViewIfNeeded()
  assert(await result.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await shot('thread-mobile')
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.reload()
  await result.waitFor()
  const comments = () => admin.get<Page<RecordItem>>(`/records?kind=comment&issueId=${issue.id}`)
  assert.equal((await comments()).total, 1)
  assert.deepEqual(await posts.evaluateAll((nodes) => nodes.map((node) => node.dataset.testid ?? 'comment')), [
    'comment',
    `thread-result-${first.id}`,
    `thread-result-${submission.id}`,
  ])
  await result.getByRole('button', { name: '回复' }).click()
  const reply = '收到，先保留原始账号。'
  await id('comment-body').fill(reply)
  await id('comment-submit').click()
  await posts.getByText(reply, { exact: true }).waitFor()
  const posted = await comments()
  assert.equal(posted.total, 2)
  assert.equal(posted.items[0]?.data.replyTo, submission.id)
  assert.match(await id('issue-detail').locator('blockquote').innerText(), /已核对负责人映射/)
  await id('comment-body').scrollIntoViewIfNeeded()
  await shot('thread')

  phase = 'jira'
  await page.goto(profile)
  await id('nav-import').click()
  await id('import-csv').fill('Issue key,Summary,Status,Assignee,Reporter\nWEB-41,核对历史缺陷记录,To Do,robot,retired')
  await page.getByText('字段、状态、类型和身份映射', { exact: true }).click()
  await id('import-mapping').fill(
    JSON.stringify({
      identities: { robot: bot.id },
      draftBots: { retired: { name: '原报告人', username: 'retired' } },
    }),
  )
  await id('import-preview').click()
  await id('import-drafts').waitFor()
  assert(await id('import-confirm').isDisabled())
  const reporter = async () => (await admin.get<Page<Bot>>('/bots')).items.find((b) => b.username === 'retired')
  assert.equal(await reporter(), undefined)
  await shot('jira-preview')
  await id('import-drafts').check()
  await id('import-confirm').click()
  await id('import-enable').waitFor({ timeout: 30000 })
  const draft = await reporter()
  assert(draft && draft.state === 'draft' && draft.role === 'none')
  const imported = (await admin.get<Page<Issue>>(`/issues?projectId=${project.id}`)).items.find(
    (i) => i.title === '核对历史缺陷记录',
  )!
  assert.equal(imported.assigneeId, bot.id)
  assert.equal((imported.fields.jira as { reporter: { actorId: string } }).reporter.actorId, draft.id)
  await shot('jira-completed')
  phase = 'mobile'
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`${baseUrl}/?space=${workspace.id}&view=bots&bot=${bot.id}`)
  await id('bot-profile').waitFor()
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await shot('mobile')
  console.log(
    JSON.stringify({
      workspace: workspace.id,
      bot: bot.id,
      homeVersion: file.version,
      issue: issue.key,
      assignment: issue.assignment,
    }),
  )
} catch (error) {
  throw new Error(`Bot browser ${phase}: ${error instanceof Error ? error.message.split('\n')[0] : 'failed'}`)
} finally {
  await browser.close()
}
