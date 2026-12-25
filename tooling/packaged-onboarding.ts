import { strict as assert } from 'node:assert'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { git } from '../apps/runner/workspace-git.ts'
import type { Profile } from '../packages/operations/onboarding.ts'
import type { Bot, Issue, Page, RecordItem, Run } from '../packages/sdk/index.ts'
import { delegate, setup } from './bot-flow.ts'
import { baseUrl } from './fixture.ts'

// Only run against a disposable test instance. No inherited HOME, shell hooks or model accounts.
assert.equal(process.env.KOI_ISOLATED_RUNNER_TEST, '1')
assert.match(baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.notEqual(new URL(baseUrl).port, '4310')
const binary = resolve(process.argv[2] ?? '.audit/runner-package/koi-runner')
const root = await realpath(await mkdtemp(join(tmpdir(), 'koi-package-test-')))
const dir = join(root, 'state'),
  bin = join(root, 'bin')
const env = {
  HOME: root,
  KOI_RUNNER_HOME: dir,
  PATH: `${bin}:/usr/bin:/bin`,
  CODEX_API_KEY: 'synthetic-alpha',
  ANTHROPIC_API_KEY: 'synthetic-beta',
  GEMINI_API_KEY: 'synthetic-gamma',
  OPENAI_API_KEY: 'synthetic-delta',
}
const exec = (...args: string[]) => {
  const result = spawnSync(binary, args, { cwd: root, env, encoding: 'utf8', timeout: 30000 })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout
}
async function until<T>(check: () => Promise<T | undefined>, label: string) {
  for (let i = 0; i < 80; i++) {
    const value = await check()
    if (value !== undefined) return value
    await delay(350)
  }
  throw Error(`timed out: ${label}`)
}
type Id = { id: string }
type Device = Id & { report: { profiles: Profile[]; isolated: boolean } }
type Agent = {
  homeSync: string
  agentId: string
  ready: boolean
  bindings: { projectId: string; approved: boolean }[]
  capabilities: { work: boolean; chat: boolean; autonomous: boolean }
}
try {
  await mkdir(dir, { mode: 0o700 })
  await mkdir(bin, { mode: 0o700 })
  const source = join(root, 'origin')
  await mkdir(source, { mode: 0o700 })
  await git(source, 'init', '-b', 'main')
  await writeFile(join(source, 'sample'), 'base')
  await git(source, 'add', 'sample')
  await git(source, '-c', 'user.name=probe', '-c', 'user.email=probe@example.test', 'commit', '-m', 'synthetic')
  await writeFile(join(source, 'sample'), 'uncommitted')
  const tools = ['codex', 'claude', 'gemini', 'opencode']
  for (const tool of tools)
    await writeFile(
      join(bin, tool),
      `#!/bin/sh
if [ "$1" = --version ]; then echo 'synthetic 1.0.0'; exit; fi
input=$(cat)
case "$input" in
 'Reply with exactly OK. Do not use any tools or access files.') echo OK ;;
 *'fixture-chat'*) echo "$input" | grep -q 'SOUL.md' || exit 1; echo '{"summary":"${tool} replied"}' ;;
 *'review-fixture-feedback'*)
   echo "$input" | grep -q 'fixture-work automatic' || exit 1
   echo "$input" | grep -q 'codex completed' || exit 1
   echo "$input" | grep -q 'runner:' || exit 1
   echo '{"summary":"codex revised after review"}' ;;
 *'fixture-work'*) if [ '${tool}' = claude ]; then [ "$(cat sample)" = base ] || exit 1; echo proof > sample; fi; echo '{"summary":"${tool} completed"}' ;;
 *) exit 1 ;;
esac\n`,
      { mode: 0o700 },
    )
  await writeFile(
    join(dir, 'sources.json'),
    JSON.stringify({ directories: [bin], repositories: [{ alias: 'demo', path: source }] }),
    { mode: 0o600 },
  )
  const { admin, workspace, project } = await setup()
  const bot = await admin.post<Bot>('/bots', { name: 'Probe', username: 'probe', state: 'active' })
  const self = await delegate(admin, bot)
  const { id: runnerId, pairCode } = await admin.post<Id & { pairCode: string }>('/devices', {
    name: 'Isolated package',
    trust: 1,
    purpose: 'personal',
  })
  const path = `/bots/${bot.id}`,
    api = path + '/onboarding'
  const get = () => admin.get<{ agents: Agent[]; devices: Device[] }>(api)
  exec('connect', '--url', baseUrl, '--device', runnerId, '--workspace', workspace.id, '--code', pairCode)
  const { report } = (await get()).devices[0]!
  assert.deepEqual(report.profiles.map((p) => p.engine).sort(), [...tools].sort())
  assert(report.profiles.every((p) => p.status === 'ready'))
  assert(report.isolated, 'OS isolation required for this probe')
  console.log('standalone pair + local scan', tools)
  await admin.post(path + '/runners', { runnerId })
  const agents = new Map<string, string>()
  for (const p of report.profiles) {
    const { agentId } = await admin.post<{ agentId: string }>(api, {
      runnerId,
      profile: p.key,
      fingerprint: p.fingerprint,
      consent: true,
      ...(p.engine === 'codex'
        ? { projectScope: { type: 'workspace', workspaceId: workspace.id }, background: true }
        : { projectId: project.id }),
      ...(p.engine === 'claude' && { mode: 'worktree', repository: 'demo' }),
      makeDefault: p.engine === 'codex',
    })
    agents.set(p.engine, agentId)
  }
  const scoped = `agents/${agents.get('codex')}/INSTRUCTIONS.md`
  const { proposalId } = await admin.post<{ proposalId: string }>(path + '/home/push', {
    reason: 'validate isolated instructions',
    changes: [{ path: scoped, baseVersion: 0, content: 'codex-only' }],
  })
  await admin.post(path + '/home/review', { proposalId, decision: 'approve' })
  assert(!JSON.stringify(await self.get(path + '/home')).includes('codex-only'))
  const daemon = spawn(binary, ['run'], { env, cwd: root, stdio: ['ignore', 'ignore', 'pipe'] })
  daemon.stderr.on('data', (d) => console.log('daemon', String(d).slice(0, 120)))
  try {
    const assigned = () =>
      JSON.parse(exec('agents')) as {
        state: string
        approved: boolean
        agents: {
          index: number
          agentId: string
          approved: boolean
          workApproved: boolean
          backgroundApproved: boolean
        }[]
      }
    await until(async () => {
      const current = assigned()
      if (current.state !== 'assigned' || current.agents.length !== agents.size) return
      assert.equal(current.approved, false)
      for (const id of agents.values()) assert.equal(current.agents.find((a) => a.agentId === id)?.approved, false)
      return true
    }, 'assignment')
    for (const [engine, id] of agents) {
      if (engine === 'codex' || engine === 'claude') {
        const { index } = assigned().agents.find((a) => a.agentId === id)!
        const review = spawnSync(binary, ['approve'], {
          cwd: root,
          env,
          input: `${index}\ny\n`,
          encoding: 'utf8',
          timeout: 15000,
        })
        assert.equal(review.status, 0, review.stderr)
        assert.match(review.stderr, /Approve\? \[y\/N\]/)
        assert.match(review.stderr, /Probe/)
        assert.match(review.stderr, /WEB/)
        if (engine === 'codex') {
          assert.match(review.stderr, /all current and future projects/)
          assert.match(review.stderr, /Background: yes/)
        } else {
          assert.match(review.stderr, /worktree/)
          assert(review.stderr.includes(source))
          assert.match(review.stderr, /Background: no/)
        }
        const choice = assigned().agents.find((a) => a.agentId === id)!
        assert(choice.approved && choice.workApproved)
        assert.equal(choice.backgroundApproved, engine === 'codex')
        console.log(engine, 'one interactive approval without project UUID passed')
      } else exec('approve', '--agent', id, '--project', project.id)
    }
    await until(
      async () =>
        (await get()).agents.filter((a) => a.capabilities.work && a.capabilities.chat && a.homeSync === 'synced')
          .length === 4
          ? true
          : undefined,
      'local approvals',
    )
    const approved = assigned()
    assert.equal(approved.approved, true)
    for (const id of agents.values()) {
      assert.equal(approved.agents.find((a) => a.agentId === id)?.approved, true)
      const home = join(dir, workspace.id, runnerId, 'bots', bot.id, id)
      const extra = join(home, 'INSTRUCTIONS.md')
      if (id === agents.get('codex')) assert.equal(await readFile(extra, 'utf8'), 'codex-only')
      else await assert.rejects(readFile(extra), { code: 'ENOENT' })
      assert.match(await readFile(join(home, 'SOUL.md'), 'utf8'), /^# SOUL/)
      assert.match(await readFile(join(home, 'Memory.md'), 'utf8'), /^# Memory/)
      assert.match(await readFile(join(home, 'AGENTS.md'), 'utf8'), /^# AGENTS/)
    }
    assert(!(await readFile(join(dir, 'last.json'), 'utf8')).includes('# SOUL'))
    console.log('independent device approvals + published Home files read back')
    for (const [engine, id] of agents) {
      const url = `${api}/${id}/test`
      await admin.post(url, { confirm: true })
      await until(async () => {
        const r = await admin.get<{ status: string }>(url)
        assert(!['failed', 'expired'].includes(r.status), engine + ' test failed')
        return r.status === 'passed' ? true : undefined
      }, engine + ' test')
      console.log(engine, 'synthetic subprocess via real device report passed')
    }
    const room = await admin.post<Id>('/conversations', { participantIds: [bot.id] })
    const messages = `/conversations/${room.id}/messages`
    await admin.post(messages, { text: 'fixture-chat', run: true })
    await until(
      async () => (JSON.stringify(await admin.get(messages)).includes('codex replied') ? true : undefined),
      'chat',
    )
    console.log('non-project chat passed')
    const future = await admin.post<Id>('/projects', { key: 'NEXT', name: 'Future project' })
    await until(async () => {
      const enrollments = (await get()).agents
      const enabled = enrollments.filter((a) => a.bindings.some((b) => b.projectId === future.id && b.approved))
      if (!enabled.length) return
      assert.deepEqual(
        enabled.map((a) => a.agentId),
        [agents.get('codex')],
      )
      assert(enabled[0]!.capabilities.autonomous)
      return true
    }, 'new project under workspace scope')
    console.log('new project only approved for workspace scratch; no second approval')
    for (const manual of [false, true]) {
      const projectId = manual ? project.id : future.id
      const item = await admin.post<Issue>('/issues', {
        projectId,
        title: 'fixture-work',
        assigneeId: bot.id,
      })
      const issue = await self.post<Issue>(`/issues/${item.id}/accept`, {})
      const { selected } = await self.get<{ selected: { agentId: string; bindingId: string } }>(
        path + '/route?projectId=' + projectId + (manual ? '&mode=Required&agentId=' + agents.get('claude') : ''),
      )
      assert.equal(selected.agentId, agents.get(manual ? 'claude' : 'codex'))
      const endpoint = `/issues/${issue.id}/dispatch`,
        body = { version: issue.version, bindingId: selected.bindingId }
      if (manual) {
        await assert.rejects(self.post(endpoint, body))
        await assert.rejects(self.post(endpoint, { ...body, manual: true }))
        await admin.post(endpoint, { ...body, manual: true })
      } else await self.post(endpoint, body)
      await until(async () => {
        const { items } = await admin.get<{ items: Run[] }>('/runs?issueId=' + issue.id)
        assert(items.length <= 1)
        if (!items.length || items[0]!.status === 'running') return
        assert.equal(items[0]!.status, 'succeeded')
        assert.equal(items[0]!.data?.background, !manual)
        return true
      }, 'issue lease + submit')
      console.log(
        manual ? 'manual authorization + worktree passed' : 'default route, dispatch, lease, submit, finish passed',
      )
    }
    assert.equal(await readFile(join(source, 'sample'), 'utf8'), 'uncommitted')
    console.log('original uncommitted file preserved')
    const codexId = agents.get('codex')!
    // No Bot token or dispatch request here. The standalone daemon must find this job via heartbeat.
    await admin.v2(
      'PUT',
      path + '/activity/policy',
      { projectId: future.id, level: 2, assignmentMode: 'execute' },
      crypto.randomUUID(),
    )
    const automatic = await admin.post<Issue>('/issues', {
      projectId: future.id,
      title: 'fixture-work automatic',
      assigneeId: bot.id,
    })
    assert.equal(automatic.assignment, 'pending')
    await until(async () => {
      const { items } = await admin.get<{ items: Run[] }>('/runs?issueId=' + automatic.id)
      assert(items.length <= 1)
      const run = items[0]
      if (!run || run.status === 'running') return
      assert.equal(run.status, 'succeeded')
      assert.equal(run.actorId, bot.id)
      assert.equal(run.data?.agentId, codexId)
      assert.equal(run.data?.background, true)
      const delivered = await admin.get<Issue>('/issues/' + automatic.id)
      assert.equal(delivered.assignment, 'accepted')
      assert.equal(delivered.status, 'In Review')
      return true
    }, 'automatic pickup via Worker and packaged Runner')
    console.log('automatic assignment to packaged Runner passed, In Review without explicit acceptance or dispatch')
    const submissions = () => admin.get<Page<RecordItem>>(`/records?kind=submission&issueId=${automatic.id}`)
    const first = (await submissions()).items[0]!
    assert.equal(first.data.summary, 'codex completed')
    await admin.post(`/submissions/${first.id}/review`, { decision: 'changes', comment: 'review-fixture-feedback' })
    const second = await until(async () => {
      const { items } = await admin.get<Page<Run>>('/runs?issueId=' + automatic.id)
      assert(items.length <= 2)
      if (items.length !== 2 || items.some((run) => run.status === 'running')) return
      assert(items.every((run) => run.status === 'succeeded' && run.actorId === bot.id && run.data?.background))
      const results = await submissions()
      assert.equal(results.total, 2)
      const v2 = results.items[0]!
      assert.equal(v2.data.summary, 'codex revised after review')
      assert.equal(v2.data.previousId, first.id)
      assert.equal(v2.data.status, 'open')
      assert.equal(results.items[1]?.data.status, 'changes')
      return v2
    }, 'rework via Worker and packaged Runner with original task, review and delivery')
    await admin.post(`/submissions/${second.id}/review`, { decision: 'approve', complete: true })
    assert.equal((await admin.get<Issue>('/issues/' + automatic.id)).status, 'Done')
    console.log(
      'rework via packaged Runner passed: original task + reviewer feedback + previous result and reference, v2 approved and Done',
    )
    await admin.patch(`${api}/${codexId}`, {
      action: 'map',
      mode: 'scratch',
      projectScope: { type: 'selected', projectIds: [project.id, future.id] },
    })
    await until(async () => {
      const current = assigned().agents.find((a) => a.agentId === codexId)!
      return current.approved && !current.workApproved && !current.backgroundApproved ? true : undefined
    }, 'remapping invalidates work grant, preserving chat')
    console.log('scope replacement blocked work and background, preserving account')
  } finally {
    if (daemon.exitCode === null) {
      const exited = once(daemon, 'exit')
      daemon.kill('SIGTERM')
      await exited
    }
  }
  exec('renew')
  await admin.patch('/devices/' + runnerId, { action: 'revoke' })
  assert.throws(() => exec('renew'))
  console.log('renew + revoke passed; synthetic engines only, release=false')
} finally {
  await rm(root, { recursive: true, force: true })
}
