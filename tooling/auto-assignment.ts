import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, type Locator } from 'playwright'
import { assignment } from '../apps/runner/approval.ts'
import { lease } from '../apps/runner/lease.ts'
import { policy, type AssignmentStatus, type Overview } from '../packages/operations/activity.ts'
import type { Profile } from '../packages/operations/onboarding.ts'
import { report } from '../packages/operations/routing.ts'
import {
  type Bot,
  Client,
  ClientError,
  type Issue,
  type Page,
  type RecordItem,
  type Run,
} from '../packages/sdk/index.ts'
import { setup } from './bot-flow.ts'
import { baseUrl } from './fixture.ts'
import { screenshotPath } from './screenshots.ts'

assert.match(process.cwd(), /\/koi-verify-\w{6}$/, 'Run in verify-koi only')
assert.equal(realpathSync(process.env.HOME!), process.cwd())
assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.API_URL ?? ''), 'Expected verify-koi loopback API')

let phase = 'setup'
async function until<T>(read: () => Promise<T>, ready: (value: T) => boolean) {
  const end = Date.now() + 30000
  while (Date.now() < end) {
    const value = await read()
    if (ready(value)) return value
    await delay(350)
  }
  throw new DOMException('Worker timeout', 'TimeoutError')
}

async function verify() {
  const { admin, owner, workspace, project } = await setup()
  const other = await admin.post<{ id: string }>('/projects', { key: 'OPS', name: '运营协作' })
  const bot = await admin.post<Bot>('/bots', { name: 'Orion', username: 'orion', state: 'active' })
  const activity = `/bots/${bot.id}/activity`
  const overview = (projectId = project.id) => admin.get<Overview>(`${activity}?projectId=${projectId}`)
  const assign = (title: string) => admin.post<Issue>('/issues', { projectId: project.id, title, assigneeId: bot.id })
  const readIssue = (item: Issue) => admin.get<Issue>(`/issues/${item.id}`)
  const runs = (item: Issue) => admin.get<Page<Run>>(`/runs?issueId=${item.id}`)

  phase = 'pair synthetic Runner'
  const { id: runnerId, pairCode } = await admin.post<{ id: string; pairCode: string }>('/devices', {
    name: 'Synthetic Runner',
    purpose: 'personal',
    trust: 1,
    slots: 1,
  })
  const device = `/devices/${runnerId}`
  const options = { baseUrl, workspace: workspace.id, version: 'v2' } as const
  const runner = new Client(options)
  const { credential } = await runner.post<{ credential: string }>(device + '/pair', { pairCode })
  const profile: Profile = {
    key: 'codex-synthetic',
    engine: 'codex',
    name: 'Synthetic',
    auth: 'local',
    status: 'ready',
    fingerprint: 'synthetic-v1',
  }
  function heartbeat(grant?: { agentId: string; bindingId: string; background: boolean }) {
    return runner.post<{ assignments: unknown[]; pendingBindings: string[] }>(
      device + '/report',
      report.parse({
        credential,
        profiles: [profile],
        engines: [profile.engine],
        scannedAt: new Date().toISOString(),
        runnerVersion: 'synthetic',
        modes: ['scratch'],
        repositories: [],
        tools: [],
        os: 'synthetic',
        arch: 'synthetic',
        slots: 1,
        isolated: true,
        accepting: true,
        approvedAgents: grant ? [grant.agentId] : [],
        approved: grant ? [grant.bindingId] : [],
        backgroundAgents: grant?.background ? [grant.agentId] : [],
      }),
    )
  }
  await heartbeat()
  await admin.linkRunner(bot.id, runnerId, crypto.randomUUID())
  const attached = await admin.attachAgent(
    bot.id,
    {
      runnerId,
      profile: profile.key,
      fingerprint: profile.fingerprint,
      consent: true,
      makeDefault: true,
      projectScope: { type: 'selected', projectIds: [project.id] },
      mode: 'scratch',
      background: true,
    },
    crypto.randomUUID(),
  )
  assert('agentId' in attached)
  const { agentId } = attached
  const target = assignment.parse((await heartbeat()).assignments[0])
  assert.equal(target.agentId, agentId)
  assert.equal(target.projectId, project.id)
  assert.equal(target.background, true)
  const { bindingId } = target
  assert(bindingId)
  const approve = (background: boolean) => heartbeat({ agentId, bindingId, background })
  const pickup = async () => lease.parse(await runner.post(device + '/lease', { credential, bindingId })).job
  await approve(true)
  assert((await admin.onboarding(bot.id)).agents[0]?.capabilities.autonomous)

  phase = 'notify only'
  const issue = await assign('核对发布清单中的待确认项')
  const status = () => admin.get<AssignmentStatus>(`/issues/${issue.id}/assignment-status`)
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM! })
  try {
    const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 960 } })
    page.setDefaultTimeout(10000)
    const id = (key: string) => page.getByTestId(key)
    const manualPosts = { accept: 0, dispatch: 0 }
    page.on('request', (request) => {
      if (request.method() !== 'POST') return
      const path = new URL(request.url()).pathname
      if (path.endsWith('/accept')) manualPosts.accept++
      if (path.endsWith('/dispatch')) manualPosts.dispatch++
    })
    async function shot(path: string, focus: Locator) {
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      await focus.evaluate((el) => el.scrollIntoView({ block: 'center' }))
      const text = await page.locator('body').innerText()
      assert(![owner.email, owner.password, admin.token!, pairCode, credential].some((secret) => text.includes(secret)))
      await page.screenshot({ path, animations: 'disabled' })
    }
    await page.goto(baseUrl)
    await page.locator('[name=email]').fill(owner.email)
    await page.locator('[name=password]').fill(owner.password)
    await id('auth-submit').click()
    await id('nav-bots').waitFor()
    const location = `${baseUrl}/?space=${workspace.id}&project=${project.id}`
    await page.goto(`${location}&view=bots&bot=${bot.id}`)
    await id('bot-tab-activity').click()
    assert(await id('assignment-mode-notify').isChecked())
    assert.equal((await overview()).assignmentMode, 'notify')
    const wake = () =>
      overview().then((v) => v.wakes.find((w) => w.issueId === issue.id && w.source === 'issue.assigned'))
    const initial = await until(wake, (w) => w?.state === 'ready')
    assert(initial)
    assert.equal((await readIssue(issue)).assignment, 'pending')
    const notifyRuns = (await runs(issue)).total
    assert.equal(notifyRuns, 0)
    assert.deepEqual((await approve(true)).pendingBindings, [])

    async function save(mode: 'accept' | 'execute') {
      const level = mode === 'execute' ? 2 : 1
      await id('assignment-level').selectOption(String(level))
      await id('assignment-mode-' + mode).check()
      const include = id('assignment-include-pending')
      assert(!(await include.isChecked()))
      if (mode === 'execute') {
        await include.check()
        await shot(screenshotPath('auto-policy'), id('assignment-level'))
      }
      const saved = page.waitForResponse(
        (r) => r.request().method() === 'PUT' && r.url().endsWith(activity + '/policy'),
      )
      await id('assignment-save').click()
      const response = await saved
      assert(response.ok())
      const input = policy.parse(response.request().postDataJSON())
      assert.equal(input.projectId, project.id)
      assert.equal(input.includePending, mode === 'execute')
      const result = await overview()
      assert.equal(result.level, level)
      assert.equal(result.assignmentMode, mode)
      assert.equal((await overview(other.id)).assignmentMode, 'notify')
      return { level: result.level, assignmentMode: result.assignmentMode, includePending: input.includePending }
    }

    phase = 'accept new assignments only'
    await save('accept')
    const acceptOnly = await assign('认领下次发布的复核任务')
    const accepted = await until(
      () => readIssue(acceptOnly),
      (i) => i.assignment === 'accepted',
    )
    assert.equal(accepted.assigneeId, bot.id)
    assert.equal(accepted.status, 'To Do')
    assert.equal((await readIssue(issue)).assignment, 'pending')
    assert.deepEqual((await approve(true)).pendingBindings, [])
    assert.equal(await pickup(), null)
    assert.equal((await status()).status, 'idle')

    phase = 'include existing assignment without background approval'
    await approve(false)
    const selected = await save('execute')
    const waiting = await until(status, (s) => s.status === 'waiting' && s.reason === 'BACKGROUND_DENIED')
    assert.equal(waiting.botId, bot.id)
    await page.goto(`${location}&view=board&issue=${issue.id}`)
    const banner = id('issue-detail').getByTestId('assignment-status')
    await banner.filter({ hasText: /后台|background access/i }).waitFor()
    assert.equal(await banner.getAttribute('data-reason'), waiting.reason)
    assert.equal((await readIssue(issue)).assignment, 'pending')
    assert.equal((await runs(issue)).total, 0)
    assert.deepEqual((await approve(false)).pendingBindings, [])
    await shot(screenshotPath('auto-waiting'), banner)

    phase = 'background approval and automatic retry'
    await until(
      () => approve(true),
      (r) => r.pendingBindings.includes(bindingId),
    )
    assert.equal((await status()).status, 'queued')
    await banner.filter({ hasText: /等待 Runner 领取|waiting for Runner pickup/i }).waitFor()
    const before = await readIssue(issue)
    assert.equal(before.assignment, 'pending')
    assert.equal(before.status, 'To Do')
    const card = (lane: string) => id(`lane-${lane}`).getByTestId(`issue-${issue.key}`)
    await card('To Do').waitFor()
    assert.equal((await runs(issue)).total, 0)
    phase = 'Runner pickup'
    const [job] = await until(
      async () => (await Promise.all([pickup(), pickup()])).filter((j) => j !== null),
      (jobs) => jobs.length === 1,
    )
    assert(job)
    const { run } = job
    assert.equal(run.actorId, bot.id)
    assert.equal(run.issueId, issue.id)
    assert.equal(run.data.agentId, agentId)
    assert.equal(run.data.bindingId, bindingId)
    assert.equal(run.data.background, true)
    const after = await readIssue(issue)
    assert.equal(after.assignment, 'accepted')
    assert.equal(after.assigneeId, bot.id)
    assert.equal((await status()).status, 'idle')

    phase = 'automatic work in progress'
    assert.equal(after.status, 'In Progress')
    assert.equal(job.issue.status, after.status)
    await card('In Progress').waitFor()
    await id('detail-close').click()
    await id('issue-detail').waitFor({ state: 'hidden' })
    await shot(screenshotPath('auto-progress'), card('In Progress'))
    await card('In Progress').click()
    await id('issue-status').waitFor()
    assert.equal(await id('issue-status').inputValue(), 'In Progress')

    phase = 'submit and finish'
    const execution = new Client({ ...options, token: job.token })
    const summary = '已核对合成发布清单，待确认项已单独列出，请评审。'
    const submission = await execution.post<RecordItem>(`/runs/${run.id}/submit`, {
      credential,
      summary,
      artifacts: ['checklist.csv'],
      evidence: ['checks.txt'],
      limitations: '仅使用合成数据，未调用模型。',
    })
    const submitted = await readIssue(issue)
    assert.equal(submitted.status, 'In Review')
    assert.equal(submitted.revision, before.revision)
    await execution.post(`/runs/${run.id}/finish`, { credential, summary })
    const result = id(`thread-result-${submission.id}`)
    await result.getByText(summary, { exact: true }).waitFor()
    await banner.waitFor({ state: 'hidden' })
    assert.match(await result.innerText(), /Orion/)
    await card('In Review').waitFor()
    assert.equal(await id('issue-status').inputValue(), 'In Review')
    await shot(screenshotPath('auto-result'), result)
    await id('detail-close').click()
    await id('issue-detail').waitFor({ state: 'hidden' })
    await page.reload()
    await card('In Review').waitFor()
    await id('lane-To Do').getByTestId(`issue-${acceptOnly.key}`).waitFor()
    await shot(screenshotPath('auto-review'), card('In Review'))

    phase = 'independent readback'
    assert.deepEqual((await approve(true)).pendingBindings, [])
    assert.equal(await pickup(), null)
    const handled = await wake()
    assert.equal(handled?.id, initial.id)
    assert.equal(handled?.runId, run.id)
    const completed = await admin.get<Page<Run>>('/runs')
    assert.equal(completed.total, 1)
    assert.equal(completed.items[0]?.id, run.id)
    assert.equal(completed.items[0]?.status, 'succeeded')
    assert.equal(completed.items[0]?.data?.background, true)
    const submissions = await admin.get<Page<RecordItem>>(`/records?kind=submission&issueId=${issue.id}`)
    assert.equal(submissions.total, 1)
    assert.equal(submissions.items[0]?.id, submission.id)
    assert.equal(submissions.items[0]?.data.runId, run.id)
    const finished = await readIssue(issue)
    assert.equal(finished.version, submitted.version)
    assert.equal(finished.status, 'In Review')
    assert.equal(submissions.items[0]?.data.status, 'open')
    console.log(
      `pickup=${after.status} submit=${submitted.status} finish=${finished.status} run=${completed.items[0]?.status} submission=${submissions.items[0]?.data.status}`,
    )
    const acceptOnlyRuns = (await runs(acceptOnly)).total
    assert.equal(acceptOnlyRuns, 0)
    assert.deepEqual(manualPosts, { accept: 0, dispatch: 0 })
    return {
      synthetic: true,
      release: false,
      workspace: workspace.id,
      projectId: project.id,
      botId: bot.id,
      runnerId,
      agentId,
      issue: issue.key,
      ...selected,
      waitingReason: waiting.reason,
      before: before.assignment,
      after: after.assignment,
      workflow: [before.status, after.status, submitted.status, finished.status],
      wakeId: initial.id,
      runId: run.id,
      background: run.data.background,
      runs: completed.total,
      submissions: submissions.total,
      notifyRuns,
      acceptOnly: accepted.assignment,
      acceptOnlyRuns,
      manualPosts,
    }
  } finally {
    await browser.close()
  }
}

try {
  console.log(JSON.stringify(await verify()))
} catch (error) {
  const code = error instanceof ClientError ? error.code : error instanceof Error ? error.name : 'failed'
  const line = error instanceof Error ? error.stack?.match(/auto-assignment.ts:\d+/)?.[0] : undefined
  console.error(`Error: automatic assignment ${phase}: ${code} at ${line ?? 'unknown'}`)
  process.exitCode = 1
}
