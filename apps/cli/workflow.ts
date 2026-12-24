import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  Client,
  type Actor,
  type Issue,
  type Me,
  type Page,
  type RecordItem,
  type Run,
} from '../../packages/sdk/index.ts'
import { execute, operations } from '../../packages/operations/index.ts'
import { apiVersion, defaultUrl } from './config.ts'

type Input = Record<string, unknown>
export type Driver = (name: string, params: Input) => Promise<unknown>
export async function workflow(mode: 'cli' | 'mcp' | 'rest' | 'mixed', mcp?: Driver) {
  const { API_TOKEN, WORKSPACE_ID, PROJECT_ID, REVIEWER_ID, API_URL } = process.env
  assert(
    API_TOKEN && WORKSPACE_ID && PROJECT_ID,
    'Set API_TOKEN, WORKSPACE_ID and PROJECT_ID for a disposable test project',
  )
  const rest = new Client({
    version: apiVersion(),
    baseUrl: API_URL ?? defaultUrl,
    workspace: WORKSPACE_ID,
    token: API_TOKEN,
  })
  const directory = mkdtempSync(join(tmpdir(), 'ac28-'))
  const entry = fileURLToPath(new URL('./index.ts', import.meta.url))
  const key = randomUUID()
  const steps: string[] = []
  async function send<T>(name: string, params: Input = {}, mixed: 'cli' | 'mcp' | 'rest' = 'cli'): Promise<T> {
    const via = mode === 'mixed' ? mixed : mode
    steps.push(`${via}/${name}`)
    if (via === 'cli')
      return JSON.parse(
        execFileSync(
          process.execPath,
          ['--import', import.meta.resolve('tsx'), entry, ...name.split('_'), '--json', '--input', '-'],
          {
            encoding: 'utf8',
            input: JSON.stringify(params),
            env: { ...process.env, CLI_HOME: directory, WORK_SESSION: key },
            maxBuffer: 8 * 1024 * 1024,
          },
        ),
      )
    if (via === 'mcp') {
      assert(mcp)
      return (await mcp(name, params)) as T
    }
    const op = operations.find((o) => o.name.replaceAll(' ', '_') === name)
    assert(op)
    return (await execute(rest, op, params)) as T
  }
  const { actor, workspace } = await send<Me>('whoami')
  assert.equal(workspace?.id, WORKSPACE_ID)
  const reviewerId =
    REVIEWER_ID ??
    (await send<Page<Actor>>('actor_list')).items.find(
      (a) => a.id !== actor.id && a.status === 'active' && ['admin', 'member'].includes(a.role),
    )?.id
  assert(reviewerId && reviewerId !== actor.id, 'Set REVIEWER_ID to another authorized member')
  const item = await send<Issue>('issue_create', {
    projectId: PROJECT_ID,
    title: `AC28 ${mode} ${key}`,
    idempotencyKey: key,
  })
  const ref = item.id
  await send('brief', { projectId: PROJECT_ID })
  const next = await send<Page<Issue>>('work_next', { projectId: PROJECT_ID, limit: 500 })
  assert(
    next.items.some((i) => i.id === ref),
    'Smoke issue was not recommended. Use an empty eligible test project.',
  )
  const claim = { ref, version: item.version, idempotencyKey: `${key}-claim` }
  const accepted = await send<Issue>('issue_claim', claim)
  assert.equal(accepted.assigneeId, actor.id)
  assert.equal((await send<Issue>('issue_claim', claim)).version, accepted.version)
  const run = await send<Run>('work_start', { ref })
  const runId = run.id
  assert.equal(run.status, 'running')
  assert.equal(run.issueId, ref)
  assert.equal(run.actorId, actor.id)
  const context = await send<{ issue: Issue; runs: Run[] }>('work_context', { ref }, 'mcp')
  assert.equal(context.issue.id, ref)
  assert.equal(context.issue.assigneeId, actor.id)
  assert(context.runs.some((r) => r.id === runId))
  const source = 'export const total = (a,b) => a+b\n'
  const code = join(directory, 'total.mjs')
  writeFileSync(code, 'export const total = (a,b) => a-b\n')
  writeFileSync(
    join(directory, 'total.test.mjs'),
    `import { total } from './total.mjs';import assert from 'node:assert/strict';assert.equal(total(3,2),5)\n`,
  )
  const failing = spawnSync(process.execPath, ['--test', 'total.test.mjs'], { cwd: directory, env: {} })
  assert.equal(failing.status, 1)
  writeFileSync(code, source)
  execFileSync(process.execPath, ['--test', 'total.test.mjs'], { cwd: directory, env: {} })
  const attachment = await send<RecordItem>(
    'file_upload',
    { issueId: ref, name: 'total.mjs', content: Buffer.from(source).toString('base64') },
    'mcp',
  )
  const saved = await send<RecordItem>(
    'work_checkpoint',
    { runId, summary: 'Total test passed; waiting for integration configuration' },
    'mcp',
  )
  assert.equal(saved.data.runId, runId)
  const integration = `import config from './config.json' with {type:'json'};import { total } from './total.mjs';import assert from 'node:assert/strict';assert.equal(total(...config.input),config.expected)`
  writeFileSync(join(directory, 'integration.mjs'), integration)
  const missing = spawnSync(process.execPath, ['integration.mjs'], { cwd: directory, env: {} })
  assert.match(missing.stderr.toString(), /ERR_MODULE_NOT_FOUND/)
  const blocker = await send<RecordItem>('work_block', { ref, reason: 'Missing integration configuration' }, 'rest')
  assert.equal((await send<Run>('run_suspend', { runId }, 'rest')).status, 'suspended')
  assert.equal((await send<Issue>('issue_get', { ref }, 'rest')).ready, false)
  writeFileSync(join(directory, 'config.json'), JSON.stringify({ input: [4, 3], expected: 7 }))
  await send('work_resolve', { recordId: blocker.id, answer: 'Added test configuration' }, 'rest')
  const resumed = await send<Run>('run_resume', { runId }, 'rest')
  assert.equal(resumed.status, 'running')
  assert.equal(resumed.id, runId)
  const live = await send<Run>('run_heartbeat', { runId }, 'mcp')
  assert.equal(live.actorId, actor.id)
  assert(Date.parse(live.leaseUntil) > Date.now())
  execFileSync(process.execPath, ['integration.mjs'], { cwd: directory, env: {} })
  const submission = await send<RecordItem>('work_submit', {
    runId,
    reviewerId,
    revision: item.revision,
    summary: 'Corrected total',
    artifacts: [`attachment:${attachment.id}`],
    evidence: ['node --test total.test.mjs: total(3,2) = 5', 'node integration.mjs: total(4,3) = 7'],
  })
  assert.equal(submission.data.status, 'open')
  assert.equal(submission.data.reviewerId, reviewerId)
  assert.equal(submission.data.runId, runId)
  await send('run_finish', { runId })
  const events = await send<Page<{ action: string }>>('events', { issueId: ref }, 'rest')
  for (const action of [
    'issue.assigned',
    'run.started',
    'record.checkpoint',
    'record.blocker',
    'blocker.resolved',
    'run.resumed',
    'record.submission',
  ])
    assert.equal(events.items.filter((e) => e.action === action).length, 1, action)
  const final = await send<Issue>('issue_get', { ref }, 'mcp')
  assert.equal(final.assigneeId, actor.id)
  assert.notEqual(final.status, 'Done')
  console.log(
    JSON.stringify({
      mode,
      actorId: actor.id,
      issueId: ref,
      runId,
      submissionId: submission.id,
      reviewerId,
      steps,
      history: events.items.map((e) => e.action),
    }),
  )
}
