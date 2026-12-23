import { chromium } from 'playwright'
import { screenshotPath } from './screenshots.ts'
import { existsSync, readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { Client, type Issue, type Run, type Page, type RecordItem } from '../packages/sdk/index.ts'
import { baseUrl } from './fixture.ts'
const demo = JSON.parse(readFileSync(process.env.DEMO_FILE ?? '.local/demo.json', 'utf8'))
const admin = new Client({ baseUrl, token: demo.token, workspace: demo.workspace }),
  agent = new Client({ baseUrl, token: demo.agent, workspace: demo.workspace })
const issue = await agent.get<Issue>('/issues/ORB-11')
if (issue.assignment === 'pending') await agent.post('/issues/ORB-11/accept')
let submission = (await agent.get<Page<RecordItem>>(`/records?kind=submission&issueId=${issue.id}`)).items[0]
if (!submission) {
  const run = await agent.post<Run>('/issues/ORB-11/start')
  await agent.post(`/runs/${run.id}/checkpoint`, { summary: '完成命令检索与焦点管理，已验证键盘顺序。' })
  submission = await agent.post<RecordItem>(`/runs/${run.id}/submit`, {
    summary: '快捷键可以唤起命令面板，方向键选择操作，Esc 返回编辑器。',
    reviewerId: demo.reviewer,
    evidence: ['键盘导航回归记录'],
    artifacts: ['command-menu.tsx'],
  })
  await agent.post(`/runs/${run.id}/finish`)
}
const executablePath = process.env.CHROMIUM ?? '/Applications/Chromium.app/Contents/MacOS/Chromium'
const browser = await chromium.launch(existsSync(executablePath) ? { executablePath } : {})
const page = await browser.newPage({ viewport: { width: 1480, height: 950 }, locale: 'zh-CN' })
const errors: string[] = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('response', (r) => {
  if (r.status() >= 400 && !(r.status() === 401 && r.url().endsWith('/me')))
    errors.push(`${r.status()} ${new URL(r.url()).pathname}`)
})
page.setDefaultTimeout(9000)
const tid = (s: string) => page.getByTestId(s),
  click = (s: string) => tid(s).click()
async function shot(name: string) {
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(380)
  await page.screenshot({ path: screenshotPath(name) })
  console.log(name, await page.title())
}
try {
  await page.goto(process.env.WEB_URL ?? 'http://localhost:4311/')
  await tid('auth-submit').waitFor()
  const logo = page.locator('img.w-logo')
  await logo.evaluate((image: HTMLImageElement) => image.decode())
  assert.equal(await logo.getAttribute('src'), await page.locator('link[rel=icon]').getAttribute('href'))
  await shot('koi')
  await page.fill('[name=email]', demo.email)
  await page.fill('[name=password]', demo.password)
  await click('auth-submit')
  await tid('issue-ORB-8').waitFor()
  await logo.evaluate((image: HTMLImageElement) => image.decode())
  await shot('board')
  await click('issue-ORB-8')
  await tid('comment-submit').waitFor()
  await page.getByText('已在窄屏', { exact: false }).first().waitFor()
  await shot('issue')
  await click('detail-close')
  await click('nav-list')
  await tid('issue-ORB-8').first().waitFor()
  await shot('list')
  await click('nav-board')
  await click('language')
  await click('theme')
  await page.getByText('In Progress', { exact: false }).first().waitFor()
  await shot('english-dark')
  await click('theme')
  await click('theme')
  await click('language')
  await click('nav-agents')
  await tid('agent-name').waitFor()
  await shot('agents')
  await click('nav-inbox')
  await tid(`request-${submission.id}`).waitFor()
  await shot('review')
  await page.setViewportSize({ width: 390, height: 844 })
  await shot('mobile')
  await page.setViewportSize({ width: 1480, height: 950 })
  await click('nav-reports')
  await tid('ops-reports').waitFor()
  await shot('reports')
  await click('nav-import')
  await tid('import-csv').fill(
    'Issue key,Issue id,Summary,Issue Type,Status,Parent id,Labels,Comment\nJRA-21,21,统一通知中心,Story,To Do,,Inbox,\nJRA-22,22,配置免打扰时段,Task,To Do,21,Web,保留历史设置\nJRA-23,23,修复跨时区提醒偏差,Bug,In Progress,21,API,\nJRA-24,24,补充帮助中心截图,Task,Done,21,Docs,',
  )
  const issueCount = async () => (await admin.get<Page<Issue>>(`/issues?projectId=${demo.project}&limit=1`)).total
  const before = await issueCount()
  await click('import-preview')
  await tid('import-confirm').waitFor()
  assert.equal(await issueCount(), before, 'Jira preview changed the project issue count')
  assert.equal((await admin.get<Page<Issue>>('/issues?q=JRA-22')).total, 0, 'Expected a fresh demo project')
  console.log('PASS Jira preview: project still has', before, 'issues; JRA-22 not yet visible')
  await shot('jira-preview')
  await click('import-confirm')
  await tid('import-enable').waitFor({ timeout: 60000 })
  assert.equal(await issueCount(), before + 4, 'Expected four new issues after confirmation')
  await shot('jira-completed')
  const after = await admin.get<Page<Issue>>('/issues?q=JRA-22')
  assert.equal(after.total, 1)
  assert.ok(after.items[0]!.parentId)
  const imported = after.items[0]!
  await click('nav-board')
  await click('search')
  await tid('search-input').fill('JRA-22')
  await page.getByRole('button', { name: imported.key + ' ' + imported.title }).click()
  await tid('issue-status').waitFor()
  const select = async (locator: ReturnType<typeof tid>, label: string) => {
    const option = locator.locator('option').filter({ hasText: label }).first()
    await option.waitFor({ state: 'attached' })
    const value = await option.getAttribute('value')
    if ((await locator.inputValue()) === value) return value
    const [response, values] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith('/issues/' + imported.id)),
      locator.selectOption({ label }),
    ])
    assert.equal(response.status(), 200)
    await page.waitForFunction(
      ([selector, value]) =>
        Array.from(document.querySelectorAll<HTMLSelectElement>('[data-testid=issue-detail] select')).some(
          (el) => el.value === value && el.selectedOptions[0]?.textContent === selector,
        ),
      [label, values[0]],
    )
    return values[0]
  }
  const sprintId = await select(
    tid('issue-detail')
      .locator('select')
      .filter({ has: page.locator('option', { hasText: 'Sprint 12' }) }),
    'Sprint 12 · 协作体验',
  )
  const assigneeId = await select(tid('issue-assignee'), 'Atlas · Agent')
  await select(tid('issue-status'), '进行中')
  const assigned = await agent.get<Issue>('/issues/' + imported.id)
  assert.equal(assigned.sprintId, sprintId)
  assert.equal(assigned.assigneeId, assigneeId)
  assert.equal(assigned.status, 'In Progress')
  if (assigned.assignment === 'pending') await agent.post(`/issues/${assigned.id}/accept`)
  await page.reload()
  await tid('issue-detail').waitFor()
  await shot('jira-agent')
  assert.equal((await admin.get<Issue>('/issues/' + imported.id)).assignment, 'accepted')
  console.log(
    'PASS Web scheduled JRA-22 as',
    assigned.key,
    'in Sprint 12, changed status and assigned to Atlas; Agent accepted via REST',
  )
  assert.deepEqual(errors, [])
  console.log(
    'PASS browser: authenticated, read comments, toggled locale and theme, reviewed Agent delivery, confirmed Jira CSV and verified hierarchy via REST',
  )
} catch (e) {
  await page.screenshot({ path: screenshotPath('browser-failed') })
  console.error(errors)
  throw e
} finally {
  await browser.close()
}
