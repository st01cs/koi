import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, type Page } from 'playwright'
import { connect } from '../apps/mcp/client.ts'
import { createAccounts } from '../apps/runner/desktop-accounts.ts'
import { desktopCore } from '../apps/runner/desktop-core.ts'
import { createPairing } from '../apps/runner/desktop-pair.ts'
import { repositories } from '../apps/runner/desktop-repositories.ts'
import { createRuntime } from '../apps/runner/desktop-runtime.ts'
import { discover } from '../apps/runner/desktop-runtime-tools.ts'
import { openStore } from '../apps/runner/desktop-store.ts'
import { createWorkspaces } from '../apps/runner/desktop-workspaces.ts'
import { git } from '../apps/runner/workspace-git.ts'
import type { Profile, ProjectScope } from '../packages/operations/onboarding.ts'
import { type Bot, Client, ClientError, type Issue, type Run } from '../packages/sdk/index.ts'
import { setup } from './bot-flow.ts'
import { baseUrl } from './fixture.ts'
import { screenshotPath } from './screenshots.ts'

assert.match(baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.equal(realpathSync(process.env.HOME!), process.cwd(), 'Run with verify.mjs run runner')
assert.match(process.cwd(), /\/koi-verify-\w{6}$/)
const primary: Profile = {
  key: 'codex-default',
  engine: 'codex',
  name: 'Codex Alpha',
  status: 'ready',
  auth: 'local',
  fingerprint: 'alpha-v1',
}
const alternate: Profile = { ...primary, key: 'codex-studio', name: 'Codex Studio', fingerprint: 'studio-v1' }
const capabilities = { chat: true, work: false, code: false, test: false, push: false, autonomous: false }
type Assignment = {
  agentId: string
  bindingId?: string
  scopeId?: string
  projectScope: ProjectScope
  bindings: { bindingId: string; projectId: string; projectKey: string }[]
}
type Agent = {
  projectScope: ProjectScope
  agentId: string
  runnerId: string
  profile: string
  name: string
  isDefault: boolean
  paused: boolean
  ready: boolean
  reason: string | null
  capabilities: typeof capabilities
}
type Request = { id: string; status: string; grants: string[]; required: string[] }
type Pending = { pending: boolean; request: Request; next: { action: string } }
type Snapshot = {
  requests: Request[]
  agents: Agent[]
  draft: { runnerId: string; profile: string } | null
  links: { runnerId: string; paused: boolean }[]
}
type Device = { id: string; online: boolean; scanRequested: boolean; paused: boolean; report: { profiles: Profile[] } }
let phase = 'setup'
async function verify() {
  phase = 'desktop pairing'
  const desktop = realpathSync(mkdtempSync('./desktop-pair-'))
  const store = openStore(desktop)
  try {
    const { admin, workspace, project } = await setup()
    const vault = new Map<string, unknown>()
    const pairing = createPairing(store, async (op, key, value) => {
      if (op === 'delete') return vault.delete(key)
      if (op === 'get') return vault.get(key) ?? null
      return vault.set(key, value)
    })
    const { id: deviceId, pairCode } = await admin.post<{ id: string; pairCode: string }>('/devices', {
      name: 'Synthetic desktop',
      purpose: 'personal',
      trust: 1,
      slots: 1,
    })
    const target = { deviceId, workspace: workspace.id, baseUrl, confirmed: true }
    const input = { ...target, action: 'connect', pairCode, alias: 'Desktop', purpose: 'personal' }
    await pairing.handle(input)
    assert.equal(store.connections().length, 1)
    await pairing.handle({ ...target, action: 'rotate' })
    assert.deepEqual(
      ((await pairing.handle({ ...target, action: 'disconnect' })) as { revocationConfirmed: boolean })
        .revocationConfirmed,
      true,
    )
    assert.equal(vault.size, 0)
    await assert.rejects(pairing.handle(input))
    assert.equal(store.connections().length, 0)
    console.log('Desktop pair, rotate, revoke and replay refusal passed (memory vault)')
    phase = 'desktop challenge'
    const challenge = (await pairing.handle({ action: 'browserStart', baseUrl })) as { id: string; challenge: string }
    const approved = await admin.post<{ id: string }>('/devices', {
      name: 'Browser desktop',
      purpose: 'personal',
      trust: 1,
      slots: 1,
      browserChallenge: challenge.challenge,
    })
    assert(!('pairCode' in approved))
    const review = (await pairing.handle({
      action: 'browserReview',
      id: challenge.id,
      workspace: workspace.id,
      deviceId: approved.id,
    })) as { alias: string }
    assert.equal(review.alias, 'Browser desktop')
    assert.equal(store.connections().length, 0)
    const confirm = { action: 'browserConfirm', id: challenge.id, confirmed: true }
    await pairing.handle(confirm)
    await assert.rejects(pairing.handle(confirm))
    phase = 'desktop heartbeat'
    const fixture = process.platform === 'darwin'
    const accounts = createAccounts(
      store,
      async () => fixture,
      async (op, key, value) => {
        if (op === 'get') return vault.get(key)
        if (op === 'delete') return vault.delete(key)
        return vault.set(key, value)
      },
    )
    const repo = realpathSync(mkdtempSync('./synthetic-repo-'))
    const local = createWorkspaces(desktop)
    const shares = await repositories(desktop, store, local, async () => fixture)
    const sourceFile = `${repo}/note.txt`
    const reportContent = {
      blocks: [{ type: 'visual', summary: '18 done', source: 'root = BarChart("Done", "days", "day", "done")' }],
      datasets: { days: [{ day: 'Friday', done: 18 }] },
    }
    let original = ''
    if (fixture) {
      phase = 'desktop pinned repository'
      await git(repo, 'init')
      writeFileSync(sourceFile, 'base\n')
      await git(repo, 'add', 'note.txt')
      await git(repo, '-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@example.invalid', 'commit', '-m', 'base')
      writeFileSync(sourceFile, 'staged\n')
      await git(repo, 'add', 'note.txt')
      writeFileSync(sourceFile, 'working\n')
      original = await git(repo, 'status', '--porcelain')
      const registered = await local({ action: 'register', path: repo, name: 'demo' })
      const id = registered.sources[0]!.id
      const { review } = await local({ action: 'preview', id, selection: [], ref: 'HEAD' })
      assert(review)
      await shares.handle({
        action: 'share',
        connection: accounts.links()[0]!.id,
        id,
        base: review.base,
        digest: review.digest,
      })
      writeFileSync(
        `${desktop}/codex`,
        `#!/bin/sh
set -eu
input=$(cat)
if printf '%s' "$input" | grep -q 'Synthetic active writer'; then
  echo "$$" > writer.pid
  i=0
  while [ "$i" -lt 150 ]; do
    i=$((i+1))
    printf x >> ticks
    sleep 0.1
  done
  exit 1
fi
if [ -f note.txt ]; then
  [ "$(cat note.txt)" = 'base' ]
  printf 'isolated change' >note.txt
  if printf '%s' "$input" | grep -q 'koi-visualize'; then
    printf '%s' '${JSON.stringify({ summary: 'Synthetic desktop review', content: reportContent })}'
    exit 0
  fi
fi
printf '{"summary":"Synthetic desktop review"}'
`,
        { mode: 0o700 },
      )
      await accounts.handle({
        action: 'addAccount',
        engine: 'codex',
        name: 'Desktop synthetic',
        connection: accounts.links()[0]!.id,
        token: crypto.randomUUID(),
      })
    }
    const core = desktopCore(store, async (_, challenge) => (fixture ? challenge : null))
    const runtime = createRuntime({
      root: desktop,
      shares: Promise.resolve(shares),
      store,
      core,
      pairing,
      accounts,
      locations: [desktop],
      enabled: () => true,
      canStart: () => fixture,
    })
    try {
      const view = await runtime.handle({ action: 'refresh' })
      assert.equal(view.devices[0]?.state, 'online')
      assert.equal(view.running, undefined)
      assert.equal(view.requests.length, 0)
      if (fixture) {
        phase = 'desktop work onboarding'
        const tool = (await discover(accounts, [desktop])).find((t) => t.account)!
        assert.equal(tool.pin.path, `${desktop}/codex`)
        const bot = await admin.post<Bot>('/bots', { name: 'Synthetic desktop', username: 'desktop', state: 'active' })
        await admin.linkRunner(bot.id, approved.id, crypto.randomUUID())
        const attached = await admin.attachAgent(
          bot.id,
          {
            runnerId: approved.id,
            profile: tool.profile.key,
            fingerprint: tool.profile.fingerprint,
            consent: true,
            makeDefault: true,
            projectScope: { type: 'selected', projectIds: [project.id] },
            mode: 'worktree',
            repository: 'demo',
            background: false,
          },
          crypto.randomUUID(),
        )
        assert('agentId' in attached)
        const refresh = () => runtime.handle({ action: 'refresh' })
        const current = await refresh()
        const row = current.requests[0]!
        assert(row.permissions.includes('work') && !row.permissions.includes('background'))
        await runtime.handle({ action: 'approve', id: row.id, minutes: 5, permissions: row.permissions })
        await refresh()
        const bindingId = current.agents[0]?.bindings[0]?.bindingId
        assert(bindingId)
        await refresh()
        phase = 'desktop work dispatch'
        const issue = await admin.post<Issue>('/issues', {
          projectId: project.id,
          title: 'Synthetic desktop task: show an OpenUI chart',
          assigneeId: bot.id,
        })
        await admin.post(`/issues/${issue.id}/dispatch`, {
          bindingId,
          manual: true,
          acceptPending: true,
          version: issue.version,
        })
        phase = 'desktop work execution'
        for (let i = 0; i < 20; i++) {
          const state = await refresh()
          if (state.history.length && !state.running) break
          await delay(200)
        }
        assert.equal(store.history()[0]?.state, 'completed')
        await refresh()
        assert.equal((await admin.get<Issue>(`/issues/${issue.id}`)).status, 'In Review')
        const runs = await admin.get<{ items: Run[] }>(`/runs?issueId=${issue.id}`)
        assert.equal(runs.items.length, 1)
        assert.equal(runs.items[0]?.status, 'succeeded')
        phase = 'desktop OpenUI readback'
        const deliveries = await admin.get<{ total: number; items: { id: string }[] }>(
          `/records?kind=submission&issueId=${issue.id}`,
        )
        assert.equal(deliveries.total, 1)
        const document = await admin.get<typeof reportContent>(`/records/${deliveries.items[0]!.id}/content`)
        assert.deepEqual(document.datasets, reportContent.datasets)
        assert.equal(document.blocks[0]?.source, reportContent.blocks[0]!.source)
        console.log('AC-VIS-14 Desktop OpenUI submission: chart and dataset read back')
        phase = 'desktop code readback'
        const item = (await local({ action: 'list' })).items[0]!
        assert.equal(item.name, runs.items[0]?.id)
        const diff = (await local({ action: 'diff', id: item.id })).review!
        assert(diff.patch.includes('isolated change'))
        const received = await local({ action: 'handoff', id: item.id, digest: diff.digest })
        assert.equal(received.items[0]?.delivery?.state, 'received')
        assert.equal(await git(repo, 'status', '--porcelain'), original)
        assert.equal(await git(repo, 'show', ':note.txt'), 'staged')
        assert.equal(readFileSync(sourceFile, 'utf8'), 'working\n')
        console.log(
          'Desktop git: pinned baseline, isolated modification, verified Diff and local receipt, source and index unchanged',
        )
        phase = 'desktop chat'
        const room = await admin.post<{ id: string }>('/conversations', { participantIds: [bot.id] })
        const messages = `/conversations/${room.id}/messages`
        await admin.post(messages, { text: 'Synthetic desktop chat', agentId: attached.agentId, run: true })
        for (let i = 0; i < 25; i++) {
          await refresh()
          if (store.history().length === 2 && !store.pendingResults() && store.history()[0]?.state === 'completed')
            break
          await delay(200)
        }
        await refresh()
        const feed = await admin.get<{ items: { text: string }[] }>(messages + '?after=0')
        assert.equal(feed.items.filter((item) => item.text === 'Synthetic desktop review').length, 1)
        assert.equal(store.history().length, 2)
        console.log('Desktop synthetic chat received once after repeated heartbeats')
        phase = 'desktop repository withdrawal'
        const [share] = shares.list(store.connections()[0]!)
        assert(share)
        const queued = await admin.post<Issue>('/issues', {
          projectId: project.id,
          title: 'Queued before local reapproval',
          assigneeId: bot.id,
        })
        const dispatchQueued = () =>
          admin.post(`/issues/${queued.id}/dispatch`, {
            bindingId,
            manual: true,
            acceptPending: true,
            version: queued.version,
          })
        await dispatchQueued()
        await shares.handle({ action: 'unshare', generation: share.generation })
        const reapprove = async () => {
          await shares.handle({
            action: 'share',
            connection: share.connection,
            id: share.id,
            base: share.base,
            digest: share.digest,
          })
          const changed = await refresh()
          const request = changed.requests[0]!
          assert(request && request.id !== row.id)
          await runtime.handle({ action: 'approve', id: request.id, minutes: 5, permissions: request.permissions })
        }
        await reapprove()
        await refresh()
        await refresh()
        assert.equal((await admin.get<Issue>(`/issues/${queued.id}`)).assignment, 'pending')
        assert.equal((await admin.get<{ items: Run[] }>(`/runs?issueId=${queued.id}`)).items.length, 0)
        await dispatchQueued()
        const withdrawn = await admin.delete<{ withdrawn: boolean }>(`/issues/${queued.id}/dispatch`)
        assert(withdrawn.withdrawn)
        console.log('AC-SD-02 Desktop same-alias replacement: fresh approval did not revive the queued dispatch')
        const [replacement] = shares.list(store.connections()[0]!)
        assert(replacement && replacement.generation !== share.generation)
        await shares.handle({ action: 'unshare', generation: replacement.generation })
        await refresh()
        const blocked = await admin.post<Issue>('/issues', {
          projectId: project.id,
          title: 'Withdrawn desktop share',
          assigneeId: bot.id,
        })
        await assert.rejects(
          admin.post(`/issues/${blocked.id}/dispatch`, {
            bindingId,
            manual: true,
            acceptPending: true,
            version: blocked.version,
          }),
          { code: 'DISPATCH_UNAVAILABLE' },
        )
        assert.equal((await admin.get<Issue>(`/issues/${blocked.id}`)).assignment, 'pending')
        assert.equal(store.history().length, 2)
        console.log('AC-SD-01 Desktop unshare: dispatch refused, assignment pending, no additional execution')

        for (const stop of ['unshare', 'emergency'] as const) {
          phase = 'desktop active writer ' + stop
          await reapprove()
          await refresh()
          const activeIssue = await admin.post<Issue>('/issues', {
            projectId: project.id,
            title: 'Synthetic active writer ' + stop,
            assigneeId: bot.id,
          })
          await admin.post(`/issues/${activeIssue.id}/dispatch`, {
            bindingId,
            manual: true,
            acceptPending: true,
            version: activeIssue.version,
          })

          let { running } = await refresh()
          for (let i = 0; i < 50 && !running?.activity.some((a) => a.stream === 'spawn'); i++) {
            await delay(100)
            running = (await runtime.handle({ action: 'status' })).running
          }
          assert(running)
          assert(running.activity.some((a) => a.stream === 'spawn'))
          const runId = running.id
          // Listing during checkout preparation competes for the workspace lock. Wait for spawn first.
          const writer = (await local({ action: 'list' })).items.find((w) => w.name === runId)
          assert(writer && writer.cwd !== item.cwd)
          const ticks = writer.cwd + '/ticks'
          for (let i = 0; i < 50 && !existsSync(ticks); i++) await delay(100)
          const group = Number(readFileSync(writer.cwd + '/writer.pid', 'utf8'))
          assert(Number.isSafeInteger(group) && group > 1)
          const writes = () => readFileSync(ticks, 'utf8').length
          assert(writes() > 0)
          if (stop === 'emergency') {
            core.policy.pause()
            runtime.reconcile()
            assert.equal(core.policy.inspect().mode, 'paused')
          }
          const before = writes()
          for (let i = 0; i < 20 && writes() === before; i++) await delay(100)
          assert(writes() > before)
          process.kill(-group, 0)
          if (stop === 'emergency') core.emergencyStop()
          else {
            const [currentShare] = shares.list(store.connections()[0]!)
            assert(currentShare)
            await shares.handle({ action: 'unshare', generation: currentShare.generation })
            runtime.reconcile()
          }
          for (let i = 0; i < 50 && core.activeCount; i++) await delay(100)
          assert.equal(core.activeCount, 0)
          assert.equal(store.history().find((r) => r.id === runId)?.state, 'cancelled')
          assert.throws(() => process.kill(-group, 0), { code: 'ESRCH' })
          const stopped = writes()
          await delay(500)
          assert.equal(writes(), stopped)
          let stoppedRuns = await admin.get<{ items: Run[] }>(`/runs?issueId=${activeIssue.id}`)
          // Local process exit precedes the asynchronous server-side cancellation.
          for (let i = 0; i < 50 && stoppedRuns.items.some((r) => r.id === runId && r.status !== 'canceled'); i++) {
            await delay(100)
            stoppedRuns = await admin.get<{ items: Run[] }>(`/runs?issueId=${activeIssue.id}`)
          }
          phase += ' server ' + stoppedRuns.items.map((r) => r.status).join(',')
          assert.deepEqual(
            stoppedRuns.items.map((r) => [r.id, r.status]),
            [[runId, 'canceled']],
          )
          const saved = await admin.get<Run>(`/runs/${runId}`)
          assert.equal(saved.data?.deviceStop, 'unconfirmed')
          assert.equal(
            (await admin.get<{ total: number }>(`/records?kind=submission&issueId=${activeIssue.id}`)).total,
            0,
          )
          assert.equal(await git(repo, 'status', '--porcelain'), original)
          assert.equal(await git(repo, 'show', ':note.txt'), 'staged')
          assert.equal(readFileSync(sourceFile, 'utf8'), 'working\n')
          console.log(
            `AC-SD-02 Desktop ${stop}: group absent, ticks stable, canceled, device stop unconfirmed, zero submissions`,
          )
          if (stop === 'unshare') await refresh()
        }
        assert.equal(core.policy.inspect().mode, 'stopped')
        await accounts.handle({ action: 'deleteAccount', id: accounts.list()[0]!.id })
        console.log('Desktop isolated synthetic work: one lease, one run, one submission, In Review')
      }
    } finally {
      await runtime.close()
    }
    await pairing.handle({ ...target, deviceId: approved.id, action: 'disconnect' })
    assert.equal(vault.size, 0)
    console.log('Desktop browser challenge, review, confirmation, replay rejection and live API heartbeat passed')
  } finally {
    store.close()
  }
  phase = 'setup'
  const { admin, owner, workspace, project } = await setup()
  const second = await admin.post<{ id: string }>('/projects', { key: 'OPS', name: '运营协作' })
  const bot = await admin.post<Bot>('/bots', { name: 'Orion', username: 'orion', template: 'engineer' })
  const root = `/bots/${bot.id}`
  assert.equal(bot.state, 'draft')
  const onboarding = root + '/onboarding'
  const snapshot = () => admin.get<Snapshot>(onboarding)
  const runner = new Client({ baseUrl, workspace: workspace.id, version: 'v2' })
  const secrets = [owner.email, owner.password, admin.token!]
  const safe = (text: string) =>
    assert(
      !secrets.some((secret) => text.includes(secret)) && !/pairCode|credential|Bearer |koi-runner connect/i.test(text),
    )
  async function station(name: string, profiles: Profile[]) {
    const { id, pairCode } = await admin.post<{ id: string; pairCode: string }>('/devices', {
      name,
      purpose: 'personal',
      trust: 1,
      slots: 1,
    })
    const path = '/devices/' + id
    const pair = () => runner.post<{ credential: string }>(path + '/pair', { pairCode })
    const { credential } = await pair()
    secrets.push(credential, pairCode)
    await assert.rejects(pair(), { code: 'PAIR_DENIED' })
    const report = (
      approvedAgents: string[] = [],
      inventory = profiles,
      paused = false,
      approved: string[] = [],
      chatResult?: { id: string; text: string },
    ) =>
      runner.post<{
        chat: { id: string; agentId: string; test: boolean } | null
        scanRequested: boolean
        assignments: Assignment[]
        pendingBindings: string[]
      }>(path + '/report', {
        credential,
        engines: ['codex'],
        profiles: inventory,
        scannedAt: new Date().toISOString(),
        paused,
        runnerVersion: 'synthetic',
        chatResult,
        repositories: [],
        modes: ['scratch', 'worktree'],
        approvedAgents,
        isolated: true,
        accepting: true,
        tools: [],
        slots: 1,
        os: 'synthetic',
        arch: 'synthetic',
        approved,
      })
    await report()
    const lease = async (bindingId: string) => {
      const { job } = await runner.post<{ job: null | { run: Run; token: string } }>(path + '/lease', {
        bindingId,
        credential,
      })
      if (!job) return null
      const api = new Client({ baseUrl, workspace: workspace.id, version: 'v2', token: job.token })
      await api.post(`/runs/${job.run.id}/finish`, { credential, summary: 'verified' })
      return job.run
    }
    return { id, path, report, lease }
  }
  phase = 'pair and tenant isolation'
  const workshop = await station('Workshop', [primary])
  const inventory = async () => {
    const { items } = await admin.get<{ items: Device[] }>('/devices')
    safe(JSON.stringify(items))
    return items
  }
  assert.deepEqual((await inventory())[0]?.report.profiles, [primary])
  const other = await setup()
  await assert.rejects(other.admin.get(onboarding), { status: 404 })
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM! })
  try {
    async function open(mobile: boolean) {
      const page = await browser.newPage({
        locale: 'zh-CN',
        viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 960 },
      })
      page.setDefaultTimeout(7500)
      const id = (key: string) => page.getByTestId(key)
      await page.goto(baseUrl)
      await page.locator('[name=email]').fill(owner.email)
      await page.locator('[name=password]').fill(owner.password)
      await id('auth-submit').click()
      await id(mobile ? 'mobile-bots' : 'nav-bots').click()
      await id('bot-row-' + bot.id).click()
      await id('bot-tab-routing').click()
      return page
    }
    async function shot(page: Page, name: string) {
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      safe(await page.locator('body').innerText())
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      await page.screenshot({ path: screenshotPath('runner-' + name), animations: 'disabled' })
    }
    phase = 'mobile login'
    const mobile = await open(true)
    const narrow = (key: string) => mobile.getByTestId(key)
    const choice = { runnerId: workshop.id, profile: primary.key, fingerprint: primary.fingerprint }
    async function draftTest() {
      await assert.rejects(admin.post(onboarding, choice), { code: 'LINK_REQUIRED' })
      await narrow('agent-add').click()
      await narrow('agent-intent-chat').check()
      await narrow('agent-consent').check()
      await narrow('agent-confirm').click()
      await narrow('agent-complete').getByTestId('capability-chat').waitFor()
      const first = (await snapshot()).agents[0]!
      phase = 'draft Bot live test'
      assert.equal(first.reason, 'BOT_UNAVAILABLE')
      assert.equal((await workshop.report()).assignments.length, 0)
      const testPath = `${onboarding}/${first.agentId}/test`
      const status = async () => (await admin.get<{ status: string }>(testPath)).status
      assert(await narrow('agent-test').isDisabled())
      await assert.rejects(admin.post(testPath, { confirm: true }), { code: 'CHAT_AGENT_UNAVAILABLE' })
      phase = 'draft Bot blocked, no assignments, missing inline activation'
      await narrow('agent-enable-bot').click()
      phase = 'enabled Bot awaiting local approval'
      await narrow('agent-enable-bot').waitFor({ state: 'hidden' })
      assert.equal((await snapshot()).agents[0]?.reason, 'LOCAL_APPROVAL_REQUIRED')
      assert.equal(await status(), 'untested')
      assert(await narrow('agent-test').isDisabled())
      assert.equal((await workshop.report()).assignments.length, 1)
      await workshop.report([first.agentId])
      phase = 'explicit live test with synthetic reply'
      mobile.once('dialog', (d) => void d.dismiss())
      await narrow('agent-test').click()
      assert.equal(await status(), 'untested')
      mobile.once('dialog', (d) => void d.accept())
      const queued = mobile.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(testPath))
      await narrow('agent-test').click()
      assert((await queued).ok())
      assert.equal(await status(), 'queued')
      const { chat } = await workshop.report([first.agentId])
      assert(chat?.test && chat.agentId === first.agentId)
      await workshop.report([first.agentId], undefined, false, [], { id: chat.id, text: 'OK' })
      assert.equal(await status(), 'passed')
      await narrow('agent-test-status')
        .filter({ hasText: /通过|Passed/ })
        .waitFor()
      console.log('Draft -> enabled -> locally approved -> confirmed -> passed (synthetic)')
      await narrow('agent-done').click()
      await admin.patch(`${onboarding}/${first.agentId}`, { action: 'detach' })
      await mobile.reload()
    }
    await draftTest()
    async function singleCandidate() {
      phase = 'mobile single candidate'
      await narrow('agent-add').click()
      await narrow('wizard-step-3').waitFor()
      assert.equal(await narrow('agent-consent').isChecked(), false)
      assert(await narrow('agent-intent-scratch').isChecked())
      assert(await narrow(`agent-project-${project.id}`).isChecked())
      assert(!(await narrow(`agent-project-${second.id}`).isChecked()))
      assert(!(await narrow('agent-background').isChecked()))
      await narrow('agent-consent').check()
      await narrow('agent-scope-workspace').check()
      assert(await narrow('agent-automatic').isDisabled())
      assert(await narrow('agent-manual').isChecked())
      assert(!(await narrow('agent-consent').isChecked()))
      await narrow('agent-scope-selected').check()
      await narrow(`agent-project-${second.id}`).check()
      await narrow('wizard-step-3').evaluate((el) => el.scrollIntoView({ block: 'start' }))
      await shot(mobile, 'mobile')
      assert(await narrow('agent-confirm').isDisabled())
      await narrow('agent-consent').check()
      await narrow('agent-confirm').click()
      await narrow('agent-complete').getByTestId('capability-chat').waitFor()
      const first = (await snapshot()).agents[0]!
      assert.equal(first.runnerId, workshop.id)
      assert.equal(first.profile, primary.key)
      assert.equal(first.reason, 'LOCAL_APPROVAL_REQUIRED')
      assert.deepEqual(first.projectScope, { type: 'selected', projectIds: [project.id, second.id] })
      const reported = await workshop.report()
      assert.equal(reported.assignments.length, 1)
      const scope = reported.assignments[0]!
      assert.deepEqual(scope.projectScope, first.projectScope)
      assert.equal(scope.bindings.length, 2)
      assert(scope.scopeId)
      const text = await narrow('agent-complete').innerText()
      assert(text.includes('koi-runner approve') && !text.includes('--project'))
      await shot(mobile, 'mobile-complete')
      await workshop.report(
        [first.agentId],
        undefined,
        false,
        scope.bindings.map((b) => b.bindingId),
      )
      assert.equal((await snapshot()).agents[0]?.capabilities.work, true)
      await narrow('agent-done').click()
      await admin.patch(`${onboarding}/${first.agentId}`, { action: 'detach' })
      await narrow('agent-wizard').waitFor({ state: 'hidden' })
      assert.deepEqual((await snapshot()).agents, [])
      return first
    }
    const first = await singleCandidate()
    phase = 'automatic project onboarding'
    await mobile.reload()
    await narrow('agent-add').click()
    await narrow('agent-consent').check()
    await narrow('agent-automatic').check()
    assert(!(await narrow('agent-consent').isChecked()))
    assert(!(await narrow('agent-include-pending').isChecked()))
    await narrow('agent-include-pending').check()
    await narrow('agent-consent').check()
    await narrow('agent-scope-workspace').check()
    assert(!(await narrow('agent-consent').isChecked()))
    await narrow('agent-scope-selected').check()
    await narrow('agent-automatic').check()
    assert(!(await narrow('agent-include-pending').isChecked()))
    await narrow('agent-consent').check()
    await narrow('agent-confirm').click()
    await narrow('agent-complete').waitFor()
    const automatic = (await snapshot()).agents[0]!
    assert.equal(automatic.reason, 'LOCAL_APPROVAL_REQUIRED')
    const activity = await admin.get<{ assignmentMode: string; level: number }>(
      `${root}/activity?projectId=${project.id}`,
    )
    assert.equal(activity.assignmentMode, 'execute')
    assert.equal(activity.level, 2)
    await narrow('agent-done').click()
    await admin.patch(`${onboarding}/${automatic.agentId}`, { action: 'detach' })
    await admin.request(
      'PUT',
      root + '/activity/policy',
      { projectId: project.id, level: 1, dailyCreates: 0, assignmentMode: 'notify', includePending: false },
      crypto.randomUUID(),
    )
    phase = 'read inventory'
    const device = await station('Studio', [primary, alternate])
    const selected = async () => {
      const row = (await inventory()).find((x) => x.id === device.id)
      assert(row?.online)
      return row
    }
    assert.deepEqual((await selected()).report.profiles, [primary, alternate])
    phase = 'select device'
    const page = await open(false)
    const id = (key: string) => page.getByTestId(key)
    async function onboard() {
      await id('agent-add').click()
      await id(`environment-pick-${device.id}-${primary.key}`).waitFor()
      await id(`environment-pick-${workshop.id}-${primary.key}`).waitFor()
      await shot(page, 'select')
      const environment = id(`environment-pick-${device.id}-${alternate.key}`)
      await environment.scrollIntoViewIfNeeded()
      await shot(page, 'profiles')
      await environment.click()
      await id('wizard-step-3').waitFor()
      phase = 'retain draft'
      await id('wizard-close').click()
      await id('agent-resume-draft').waitFor()
      const draft = await snapshot()
      assert.equal(draft.draft?.runnerId, device.id)
      assert.equal(draft.draft.profile, alternate.key)
      assert.deepEqual(draft.agents, [])
      await page.reload()
      await id('agent-resume-draft').click()
      phase = 'confirm'
      const name = 'Studio Builder'
      await id('agent-name').fill(name)
      await id('agent-scope-workspace').check()
      await id('agent-background').check()
      await id('agent-consent').check()
      await shot(page, 'workspace-scope')
      await id('agent-manual').check()
      assert(!(await id('agent-consent').isChecked()))
      await id('agent-intent-chat').check()
      await id('agent-consent').check()
      await shot(page, 'confirm')
      await id('agent-confirm').click()
      await id('agent-complete').waitFor()
      phase = 'local approval required'
      const attached = await snapshot()
      safe(JSON.stringify(attached))
      assert.equal(attached.agents.length, 1)
      assert.equal(attached.draft, null)
      const agent = attached.agents[0]!
      const { agentId } = agent
      assert(agentId && !agent.ready && agent.isDefault)
      assert.equal(agent.reason, 'LOCAL_APPROVAL_REQUIRED')
      assert.equal(agent.capabilities.chat, false)
      assert.equal(agent.name, name)
      assert.equal(agent.runnerId, device.id)
      assert.equal(agent.profile, alternate.key)
      const complete = id('agent-complete')
      assert.equal(await complete.getByTestId('capability-chat').getAttribute('data-ready'), 'false')
      await shot(page, 'approval')
      await id('agent-done').click()
      return agent
    }
    const agent = await onboard()
    const { agentId, name } = agent
    phase = 'local approval and capabilities'
    const heartbeat = (profiles?: Profile[]) => device.report([agentId], profiles)
    const assignment = (await heartbeat()).assignments.find((x) => x.agentId === agentId)
    assert(assignment)
    assert.deepEqual(assignment.projectScope, { type: 'none' })
    assert.deepEqual(assignment.bindings, [])
    const approved = (await snapshot()).agents[0]!
    assert(approved.ready)
    assert.deepEqual(approved.capabilities, capabilities)
    await page.reload()
    const row = id('agent-row-' + agentId)
    await row.getByTestId('agent-details').click()
    assert((await row.innerText()).includes(name))
    for (const [key, value] of Object.entries(capabilities)) {
      const badge = row.getByTestId('capability-' + key)
      await badge.waitFor()
      assert.equal(await badge.getAttribute('data-ready'), String(value))
    }
    await shot(page, 'capabilities')
    phase = 'duplicate confirmation'
    const attach = { runnerId: device.id, profile: alternate.key, fingerprint: alternate.fingerprint, name }
    const retries = await Promise.all([admin.post(onboarding, attach), admin.post(onboarding, attach)])
    for (const result of retries) assert.deepEqual(result, { agentId, created: false })
    const env = {
      API_TOKEN: admin.token,
      API_URL: baseUrl,
      WORKSPACE_ID: workspace.id,
      KOI_API_VERSION: 'v2',
      CLI_HOME: process.env.CLI_HOME,
    }
    function cli<T>(...args: string[]): T {
      const result = spawnSync(process.execPath, ['dist/cli.js', ...args, '--json'], {
        encoding: 'utf8',
        env,
        timeout: 10000,
      })
      assert.equal(result.status, 0)
      safe(result.stdout)
      return JSON.parse(result.stdout)
    }
    const readCLI = () => cli<Snapshot>('bot', 'onboarding', bot.id)
    phase = 'CLI readback'
    assert.deepEqual(readCLI().agents, [approved])
    phase = 'Web pause'
    await row.getByTestId('agent-pause').click()
    await row.getByTestId('agent-resume').waitFor()
    const paused = readCLI().agents[0]!
    assert(paused.paused && !paused.ready && !paused.capabilities.chat)
    phase = 'CLI resume'
    cli('bot', 'agent', 'update', bot.id, agentId, '--action', 'resume')
    async function verifyMcp() {
      phase = 'MCP discovery'
      const mcp = await connect(env, undefined, true)
      try {
        const tools = (await mcp.listTools()).tools.map((t) => t.name)
        assert(tools.includes('bot_onboarding') && tools.includes('bot_agent_update'))
        assert(!tools.includes('runner_grant') && !tools.includes('device_update'))
        async function call<T>(tool: string, args: Record<string, unknown>) {
          const result = await mcp.callTool({ name: tool, arguments: args })
          assert(!result.isError && result.structuredContent)
          safe(JSON.stringify(result.structuredContent))
          return result.structuredContent as T
        }
        const target = { botId: bot.id }
        phase = 'MCP readback'
        const resumed = (await call<Snapshot>('bot_onboarding', target)).agents[0]!
        assert.equal(resumed.agentId, agentId)
        assert(!resumed.paused && resumed.ready && resumed.capabilities.chat)
        phase = 'MCP default'
        await call('bot_agent_update', { ...target, agentId, action: 'unset' })
        assert.equal((await snapshot()).agents[0]?.isDefault, false)
        await call('bot_agent_update', { ...target, agentId, action: 'default' })
        assert.equal(readCLI().agents[0]?.isDefault, true)
        phase = 'MCP reject self grant'
        const args = { ...target, ...choice }
        const denied = await mcp.callTool({ name: 'bot_agent_add', arguments: { ...args, consent: true } })
        assert.equal(denied.isError, true)
        assert.deepEqual((await snapshot()).requests, [])
        phase = 'MCP request'
        const pending = await call<Pending>('bot_agent_add', args)
        assert(pending.pending && pending.next.action === 'await_grants')
        assert.deepEqual(pending.request.required, ['device', 'account'])
        assert.deepEqual(pending.request.grants, [])
        const requestId = pending.request.id
        const path = workshop.path + '/requests/' + requestId
        await assert.rejects(admin.patch(path, { action: 'approve', grants: ['project'] }), { code: 'GRANT_DENIED' })
        phase = 'partial approval'
        const partial = await admin.patch<Request>(path, { action: 'approve', grants: ['device'] })
        assert.equal(partial.status, 'pending')
        const retry = cli<Pending>(
          'bot',
          'agent',
          'add',
          bot.id,
          '--runner',
          workshop.id,
          '--profile',
          primary.key,
          '--non-interactive',
        )
        assert(retry.pending && retry.request.id === requestId)
        assert.deepEqual(retry.request.grants, ['device'])
        assert.equal((await snapshot()).agents.length, 1)
        phase = 'approved retry'
        const granted = await admin.patch<Request>(path, { action: 'approve', grants: ['account'] })
        assert.equal(granted.status, 'approved')
        assert.equal((await snapshot()).agents.length, 1)
        const added = await call<{ agentId: string; created: boolean }>('bot_agent_add', args)
        assert(added.created && added.agentId !== first.agentId)
        const agents = readCLI().agents
        assert.equal(agents.length, 2)
        assert.equal(agents.find((x) => x.isDefault)?.agentId, agentId)
        assert.equal(agents.find((x) => x.agentId === added.agentId)?.reason, 'LOCAL_APPROVAL_REQUIRED')
        await call('bot_agent_update', { ...target, agentId: added.agentId, action: 'detach' })
        assert.deepEqual(
          (await snapshot()).agents.map((x) => x.agentId),
          [agentId],
        )
        return {
          requestId,
          agentId: added.agentId,
          selfGrantRejected: denied.isError,
          partial: retry.request.grants,
          approval: granted.status,
          created: added.created,
          resumed: resumed.ready,
        }
      } finally {
        await mcp.close()
      }
    }
    const grants = await verifyMcp()
    phase = 'pending assignment and one-shot authorization'
    const item = await admin.post<Issue>('/issues', {
      projectId: project.id,
      title: '手动执行一次',
      assigneeId: bot.id,
    })
    const issuePath = '/issues/' + item.id
    const pending = async () => assert.equal((await admin.get<Issue>(issuePath)).assignment, 'pending')
    await pending()
    await page.reload()
    await row.getByTestId('agent-details').click()
    await row.getByText('工作环境与仓库', { exact: true }).click()
    await row.getByTestId('agent-intent-scratch').check()
    await row.getByTestId(`agent-project-${second.id}`).check()
    await row.getByTestId('agent-map').scrollIntoViewIfNeeded()
    await shot(page, 'selected-scope')
    const saved = page.waitForResponse(
      (r) => r.request().method() === 'PATCH' && r.url().endsWith(`${onboarding}/${agentId}`),
    )
    await row.getByTestId('agent-map').click()
    assert((await saved).ok())
    await row.getByText('koi-runner approve', { exact: true }).first().waitFor()
    const mapped = (await heartbeat()).assignments.find((a) => a.agentId === agentId)!
    assert.equal(mapped.bindings.length, 2)
    const bindingId = mapped.bindings.find((b) => b.projectId === project.id)?.bindingId
    assert(bindingId)
    assert.equal((await snapshot()).agents[0]?.capabilities.work, false)
    const dispatch = issuePath + '/dispatch'
    const body = { bindingId, version: item.version, manual: true }
    await assert.rejects(admin.post(dispatch, body), { code: 'NOT_ACCEPTED' })
    await assert.rejects(admin.post(issuePath + '/accept', {}), { code: 'NOT_ASSIGNEE' })
    const approveWork = () => device.report([agentId], undefined, false, [bindingId])
    await approveWork()
    assert.equal(await device.lease(bindingId), null)
    await page.reload()
    await row.getByTestId('agent-details').click()
    await row.locator('[name=issue]').fill(item.key)
    const cancel = page.waitForEvent('dialog').then((dialog) => dialog.dismiss())
    await row.getByTestId('agent-dispatch').click()
    await cancel
    await pending()
    assert.equal(await device.lease(bindingId), null)
    await admin.post(dispatch, { ...body, acceptPending: true })
    await admin.patch(issuePath, { version: item.version, title: '修订后的工作项' })
    assert.equal(await device.lease(bindingId), null)
    await pending()
    const sent = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(dispatch))
    page.once('dialog', (dialog) => dialog.accept())
    await row.getByTestId('agent-dispatch').click()
    assert((await sent).ok())
    await pending()
    await heartbeat()
    await assert.rejects(device.lease(bindingId), { code: 'DEVICE_REFUSED' })
    await pending()
    assert.deepEqual((await approveWork()).pendingBindings, [bindingId])
    const run = await device.lease(bindingId)
    assert.equal(run?.actorId, bot.id)
    assert.equal(run?.data?.background, false)
    assert.equal((await admin.get<Issue>(issuePath)).assignment, 'accepted')
    assert.equal(await device.lease(bindingId), null)
    phase = 'workspace grant, future project, revocation'
    const workspaceScope = { type: 'workspace', workspaceId: workspace.id }
    const map = (projectScope: ProjectScope) =>
      admin.patch(`${onboarding}/${agentId}`, { action: 'map', projectScope, mode: 'scratch' })
    await assert.rejects(map({ type: 'workspace', workspaceId: other.workspace.id }))
    await assert.rejects(map({ type: 'selected', projectIds: [other.project.id] }))
    cli('bot', 'agent', 'update', bot.id, agentId, '--action', 'map', '--project-scope', JSON.stringify(workspaceScope))
    const workspaceGrant = (await approveWork()).assignments[0]!
    assert.notEqual(workspaceGrant.scopeId, mapped.scopeId)
    assert.deepEqual(workspaceGrant.projectScope, workspaceScope)
    assert.equal((await snapshot()).agents[0]?.capabilities.work, false)
    const future = await admin.post<{ id: string }>('/projects', { key: 'LAB', name: '实验项目' })
    const expanded = (await heartbeat()).assignments[0]!
    assert.equal(expanded.scopeId, workspaceGrant.scopeId)
    assert(expanded.bindings.some((b) => b.projectId === future.id))
    assert.equal(expanded.bindings.length, 3)
    const ids = expanded.bindings.map((b) => b.bindingId)
    await device.report([agentId], undefined, false, ids)
    assert.equal(readCLI().agents[0]?.capabilities.work, true)
    phase = 'deny hidden project before next heartbeat'
    const route = () =>
      admin.get<{ selected: { bindingId: string } | null }>(
        `${root}/route?mode=Required&agentId=${agentId}&projectId=${future.id}`,
      )
    const futureBinding = expanded.bindings.find((b) => b.projectId === future.id)!.bindingId
    assert.equal((await route()).selected?.bindingId, futureBinding)
    await admin.post(`/projects/${future.id}/roles`, { actorId: bot.id, role: 'none' })
    assert.equal((await route()).selected, null)
    const restricted = await device.report([agentId], undefined, false, ids)
    assert(!restricted.assignments[0]!.bindings.some((b) => b.projectId === future.id))
    await admin.post(`/projects/${future.id}/roles`, { actorId: bot.id, role: 'member' })
    phase = 'withdraw all work, retain chat'
    await admin.patch(`${device.path}/agents/${agentId}/grants`, { revoke: 'project' })
    const revoked = (await device.report([agentId], undefined, false, ids)).assignments[0]!
    assert.equal(revoked.bindings.length, 0)
    assert.deepEqual(readCLI().agents[0]?.capabilities, capabilities)
    phase = 'settings'
    async function settings(p: Page) {
      await p.getByTestId('nav-settings').click()
      await p.getByTestId('tab-runners').click()
      const row = p.getByTestId('runner-row-' + device.id)
      await row.getByTestId('runner-details').click()
      await row.getByTestId('runner-scan').waitFor()
      const details = await row.innerText()
      assert(details.includes(alternate.name) && details.includes(bot.name))
      await row.getByTestId('runner-details').scrollIntoViewIfNeeded()
      return row
    }
    const detail = await settings(page)
    await shot(page, 'settings')
    phase = 'grant review'
    await detail.getByTestId('runner-grants').click()
    await detail.getByTestId('runner-withdraw-account').scrollIntoViewIfNeeded()
    await shot(page, 'grants')
    phase = 'settings scan'
    const scan = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith(device.path))
    await detail.getByTestId('runner-scan').click()
    assert((await scan).ok())
    assert((await selected()).scanRequested)
    await heartbeat()
    assert.equal((await selected()).scanRequested, false)
    phase = 'mobile settings'
    await narrow('mobile-more').click()
    const mobileDetail = await settings(mobile)
    await shot(mobile, 'mobile-settings')
    phase = 'mobile platform pause'
    await mobileDetail.getByTestId('runner-pause').click()
    await mobileDetail.getByTestId('runner-resume').waitFor()
    assert((await selected()).paused)
    assert.equal(readCLI().agents[0]?.ready, false)
    cli('runner', 'update', device.id, '--action', 'resume')
    assert.equal((await snapshot()).agents[0]?.ready, true)
    phase = 'local pause survives platform resume'
    await device.report([agentId], undefined, true)
    cli('runner', 'update', device.id, '--action', 'resume')
    const local = (await snapshot()).agents[0]!
    assert(!local.ready && local.reason === 'DEVICE_REFUSED')
    await heartbeat()
    assert.equal(readCLI().agents[0]?.ready, true)
    phase = 'link pause'
    const link = `${root}/runners/${device.id}`
    await admin.patch(link, { action: 'pause' })
    const blocked = readCLI()
    assert(blocked.links.some((x) => x.runnerId === device.id && x.paused))
    assert.equal(blocked.agents[0]?.ready, false)
    await admin.patch(link, { action: 'resume' })
    assert.equal(readCLI().agents[0]?.ready, true)
    phase = 'profile drift'
    await heartbeat([primary, { ...alternate, fingerprint: 'studio-v2' }])
    const changed = (await snapshot()).agents[0]!
    assert.equal(changed.reason, 'PROFILE_CHANGED')
    assert.equal(changed.capabilities.chat, false)
    await assert.rejects(admin.post(onboarding, { ...attach, consent: true }), { code: 'PROFILE_CHANGED' })
    await heartbeat()
    const restored = await snapshot()
    assert.equal(restored.agents.length, 1)
    assert.equal(restored.agents[0]?.ready, true)
    phase = 'individual grant withdrawal'
    cli('runner', 'withdraw', device.id, agentId, '--revoke', 'account')
    assert.equal((await snapshot()).agents[0]?.reason, 'CONNECTION_UNAVAILABLE')
    assert(!(await heartbeat()).assignments.some((x) => x.agentId === agentId))
    phase = 'detach'
    cli('bot', 'agent', 'update', bot.id, agentId, '--action', 'detach')
    await assert.rejects(admin.patch(`${onboarding}/${agentId}`, { action: 'resume' }), { code: 'AGENT_NOT_FOUND' })
    assert.deepEqual((await snapshot()).agents, [])
    assert(!(await heartbeat()).assignments.some((x) => x.agentId === agentId))
    console.log(
      JSON.stringify({
        synthetic: true,
        release: false,
        entries: ['Web', 'REST', 'CLI', 'MCP stdio'],
        workspace: workspace.id,
        botId: bot.id,
        runnerId: device.id,
        agentId,
        profile: agent.profile,
        before: agent.reason,
        mobile: first.agentId,
        grants,
        localPause: local.reason,
        localApproval: approved.ready,
        manualRun: run.id,
        scopedProjects: {
          selected: mapped.bindings.length,
          expanded: expanded.bindings.length,
          revoked: revoked.bindings.length,
        },
        linkPaused: blocked.agents[0]?.reason,
        restored: restored.agents[0]?.ready,
        capabilities: approved.capabilities,
        duplicateCount: retries.length,
        paused: paused.paused,
        rejected: changed.reason,
        detached: true,
      }),
    )
  } finally {
    await browser.close()
  }
}
try {
  await verify()
} catch (error) {
  const code = error instanceof ClientError ? error.code : error instanceof Error ? error.name : 'failed'
  const line = error instanceof Error ? error.stack?.match(/runner-flow.ts:\d+/)?.[0] : undefined
  console.error(`Error: Runner ${phase} ${code} at ${line ?? 'unknown'}`)
  process.exitCode = 1
}
