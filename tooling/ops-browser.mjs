import { chromium } from 'playwright'
import { screenshotPath } from './screenshots.ts'
import assert from 'node:assert/strict'
const browser = await chromium.launch({
  executablePath:
    process.env.CHROMIUM ||
    (process.platform === 'darwin' ? '/Applications/Chromium.app/Contents/MacOS/Chromium' : undefined),
  headless: true,
})
const p = await browser.newPage({ viewport: { width: 1280, height: 850 } })
p.setDefaultTimeout(10000)
const errors = []
p.on('pageerror', (err) => {
  errors.push(err.message)
  console.log(err.stack)
})
p.on('response', (r) => {
  if (r.status() >= 400) console.log(r.status(), new URL(r.url()).pathname)
})
p.on('dialog', (d) => d.accept('Synthetic check'))
const id = (s) => p.getByTestId(s),
  click = (s) => id(s).click(),
  input = (s, v) => id(s).fill(v)
const base = process.env.WEB_URL ?? 'http://localhost:4311'
let space = ''
const request = async (path, data, token) => {
  const res = await p.request.fetch(base + '/api/v1' + path, {
    method: data ? 'POST' : 'GET',
    headers: { ...(space && { 'X-Workspace-Id': space }), ...(token && { Authorization: 'Bearer ' + token }) },
    ...(data && { data }),
  })
  if (!res.ok()) throw Error([path, res.status(), (await res.json()).error.code].join(' '))
  return res.json()
}
try {
  const me = await request('/register', {
    name: 'Operator',
    email: `ops-${crypto.randomUUID()}@example.org`,
    password: crypto.randomUUID(),
  })
  space = (await request('/workspaces', { name: 'Ops check' })).id
  const project = await request('/projects', { key: 'OPS', name: 'Operations' })
  const issue = await request('/issues', { projectId: project.id, title: 'Check request', criteria: ['tests passed'] })
  await p.goto(base)
  async function nav(name) {
    await click('nav-' + name)
    await id('ops-' + name).waitFor()
    console.log(name)
  }
  await nav('agents')
  await input('agent-name', 'Test agent')
  await input('agent-capabilities', 'qa, react')
  await p.locator('select[name=role]').first().selectOption('member')
  await click('agent-create')
  await id('ops-secret').waitFor()
  const token = await id('ops-secret').inputValue()
  assert(token)
  await click('secret-close')
  await id('ops-secret').waitFor({ state: 'hidden' })
  await p.getByText('Test agent', { exact: true }).first().waitFor()
  await p.screenshot({ path: screenshotPath('ops-agents') })
  await click('tab-runners')
  await input('runner-name', 'Test runner')
  await click('runner-create')
  await id('ops-secret').waitFor()
  await click('secret-close')
  await click('tab-dispatch')
  await nav('settings')
  await input('member-email', `not-registered-${crypto.randomUUID()}@example.org`)
  await click('member-add')
  await p.locator('.o-alert').waitFor()
  await click('tab-workflow')
  await click('workflow-save')
  await p.getByRole('status').first().waitFor()
  for (const name of ['teams', 'components', 'releases', 'audit']) await click('tab-' + name)
  await nav('automation')
  await input('rule-name', 'Test notification')
  await click('rule-create')
  await p.getByText('Test notification', { exact: true }).waitFor()
  await click('tab-webhooks')
  await click('tab-github')
  await nav('reports')
  await id('report-total').waitFor()
  assert.equal(await id('report-total').innerText(), '1')
  await p.locator('.ops [name=issueId]').selectOption(issue.id)
  await p.locator('.ops [name=minutes]').fill('45')
  await p.locator('.ops .o-primary').click()
  await p.getByText('45', { exact: true }).waitFor()
  await p.screenshot({ path: screenshotPath('ops-report') })
  const decision = await request(`/issues/${issue.id}/decisions`, { question: 'Ready?', toId: me.actor.id })
  const approval = await request(
    `/issues/${issue.id}/approvals`,
    { reason: 'Audit test', toId: me.actor.id, minutes: 20, permission: 'waive' },
    token,
  )
  const decline = await request(
    `/issues/${issue.id}/approvals`,
    { reason: 'Reject this request', toId: me.actor.id, minutes: 30, permission: 'waive' },
    token,
  )
  await nav('inbox')
  await p.setViewportSize({ width: 390, height: 844 })
  await click('approve-' + approval.id)
  await id('request-' + approval.id).waitFor({ state: 'hidden' })
  await click('reject-' + decline.id)
  await id('request-' + decline.id).waitFor({ state: 'hidden' })
  const approvals = await request('/records?kind=approval')
  assert.equal(approvals.items.find((r) => r.id === approval.id).data.status, 'approved')
  assert.equal(approvals.items.find((r) => r.id === decline.id).data.status, 'declined')
  await input('answer-' + decision.id, 'Ready')
  await click('approve-' + decision.id)
  await id('request-' + decision.id).waitFor({ state: 'hidden' })
  await click('tab-history')
  await id('request-' + decision.id).waitFor()
  await click('tab-notifications')
  const run = await request(`/issues/${issue.id}/start`, { claim: true }, token)
  const sub = await request(
    `/runs/${run.id}/submit`,
    { summary: 'test', reviewerId: me.actor.id, evidence: ['run-test'] },
    token,
  )
  await click('tab-pending')
  await click('ops-refresh')
  await p.locator('[name=result0]').selectOption('passed')
  await p.setViewportSize({ width: 390, height: 844 })
  await p.screenshot({ path: screenshotPath('ops-mobile') })
  assert(await p.locator('.ops').evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
  await click('approve-' + sub.id)
  await id('request-' + sub.id).waitFor({ state: 'hidden' })
  await p.setViewportSize({ width: 1280, height: 850 })
  await nav('runs')
  await p.setViewportSize({ width: 390, height: 844 })
  await id('stop-' + run.id)
    .locator('button')
    .click()
  await p.locator('[data-state=canceled]').waitFor()
  assert.equal((await request('/runs/' + run.id)).status, 'canceled')
  assert.equal((await request('/records?kind=submission')).items[0].data.verified, true)
  await p.screenshot({ path: screenshotPath('ops-stopped') })
  console.log('Verified approved + declined, submission verified, run canceled:', run.id)
  await p.setViewportSize({ width: 1280, height: 850 })
  await click('language')
  await p.locator('.ops h1').getByText('Runs').waitFor()
  await click('theme')
  await nav('settings')
  await click('tab-workflow')
  await p.locator('.ops select').first().selectOption('Bug')
  await click('workflow-save')
  await p.getByRole('status').first().waitFor()
  assert((await request('/projects')).items[0].workflows.Bug)
  assert.deepEqual(errors, [])
  console.log(
    'PASS register/agent/credential/pairing/workflow/rule/worklog/mobile access approval & rejection/decision/review/stop/status readback',
  )
} catch (e) {
  console.error(errors, e.message, await p.locator('.o-alert').allTextContents())
  process.exitCode = 1
} finally {
  await browser.close()
}
