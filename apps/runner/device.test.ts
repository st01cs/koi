import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { main, prepareRunner } from './index.ts'
import { executeLease, lease } from './lease.ts'

const spawn = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  spawn,
}))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  spawn.mockReset()
})

function device() {
  const binding = {
    bindingId: randomUUID(),
    repository: process.cwd(),
    engine: 'codex',
    mode: 'worktree',
    model: 'synthetic',
    modelKey: randomUUID(),
  }
  const config = {
    version: 'v2',
    baseUrl: 'https://runner.invalid',
    workspace: randomUUID(),
    deviceId: randomUUID(),
    pairCode: randomUUID(),
    tools: ['git'],
    bindings: [binding],
  }
  return { config, binding }
}

it('opts into a standalone device without a business token, implicit bindings or trusted-host fallback', async () => {
  const { config, binding } = device()
  await expect(prepareRunner(config, '/unused')).resolves.toBeTypeOf('function')
  await expect(prepareRunner({ ...config, bindings: [] }, '/unused')).resolves.toBeTypeOf('function')
  for (const patch of [
    { version: undefined },
    { token: randomUUID() },
    { baseUrl: 'http://remote.invalid' },
    { bindings: [binding, binding] },
    { tools: undefined },
    ...[{ token: randomUUID() }, { mode: 'checkout' }, { isolation: 'trusted-host' }, { engine: 'unknown' }].map(
      (extra) => ({ bindings: [{ ...binding, ...extra }] }),
    ),
  ])
    await expect(prepareRunner({ ...config, ...patch }, '/unused')).rejects.toThrow()
})

async function fixture() {
  const { config, binding } = device()
  const root = await mkdtemp(join(tmpdir(), 'koi-device-'))
  const file = join(root, 'config.json')
  const credential = randomUUID()
  const token = randomUUID()
  const controller = new AbortController()
  const actorId = randomUUID()
  const now = new Date().toISOString()
  const issue = {
    id: randomUUID(),
    key: 'TEST-1',
    projectId: randomUUID(),
    title: 'Private issue',
    description: 'Private description',
    type: 'task',
    status: 'Doing',
    priority: 'medium',
    assigneeId: actorId,
    assignment: 'accepted',
    revision: 3,
    version: 5,
    parentId: null,
    labels: [],
    blockedBy: [],
    sprintId: null,
    rank: 1,
    createdAt: now,
    updatedAt: now,
    criteria: ['test'],
    fields: {},
    ready: true,
  }
  const run = {
    id: randomUUID(),
    issueId: issue.id,
    actorId,
    status: 'running',
    revision: 3,
    createdAt: now,
    updatedAt: now,
    leaseUntil: new Date(Date.now() + 120000).toISOString(),
    data: {
      bindingId: binding.bindingId,
      runnerId: config.deviceId,
      scope: 'write',
      connectionAuth: 'apiKey',
      customEndpoint: false,
      engine: 'codex',
      model: 'synthetic',
      mode: 'worktree',
      timeoutMinutes: 5,
      tools: ['git'],
    },
  }
  const directives = [{ path: 'SOUL.md', version: 1, content: 'Private instruction' }]
  const job = {
    issue,
    run,
    token,
    directives,
    memories: [{ id: randomUUID(), version: 2, content: 'Approved experience' }],
  }
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const requests: { path: string; body: Record<string, unknown>; headers: Headers; method: string }[] = []
  const devicePath = `/devices/${config.deviceId}`
  const runPath = `/runs/${run.id}`
  const stop = () => controller.abort()
  const handlers: Record<string, (body: Record<string, unknown>) => unknown> = {
    [`${devicePath}/pair`]: () => ({ runnerId: config.deviceId, credential }),
    [`${devicePath}/report`]: () => ({ runnerId: config.deviceId }),
    [`${devicePath}/lease`]: () => ({ job }),
    [`${runPath}/heartbeat`]: () => ({ ...run, currentRevision: 3 }),
    [`${runPath}/checkpoint`]: () => ({}),
    [`${runPath}/submit`]: () => ({}),
    [`${runPath}/finish`]: () => {
      stop()
      return {}
    },
    [`${runPath}/cancel`]: () => ({}),
  }
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = url.replace(`${config.baseUrl}/api/v2`, '')
    const body = JSON.parse(String(init.body))
    requests.push({ path, body, headers: new Headers(init.headers), method: init.method! })
    const result = handlers[path]?.(body)
    if (!result) stop()
    return result instanceof Response ? result : Response.json(result ?? {}, { status: result ? 200 : 403 })
  })
  const start = async (input: unknown = config, signal = controller.signal) => {
    await writeFile(file, JSON.stringify(input), { mode: 0o600 })
    await main(file, AbortSignal.any([signal, AbortSignal.timeout(14000)]))
  }
  const output = () => [...log.mock.calls, ...error.mock.calls].flat().join('\n')
  return {
    file,
    config,
    binding,
    job,
    credential,
    handlers,
    requests,
    devicePath,
    runPath,
    start,
    stop,
    output,
    cleanup: () => rm(root, { force: true, recursive: true }),
  }
}

it('pairs once before binding and refuses to reuse a device credential in another workspace or origin', async () => {
  const f = await fixture()
  try {
    const idle = { ...f.config, bindings: [] }
    const { pairCode, ...paired } = idle
    for (const input of [idle, paired]) {
      const stop = new AbortController()
      f.handlers[`${f.devicePath}/report`] = () => {
        stop.abort()
        return {}
      }
      await f.start(input, stop.signal)
    }
    const state = join(`${f.file}.state`, idle.deviceId, 'credential')
    expect((await stat(state)).mode & 0o777).toBe(0o600)
    expect(await readFile(state, 'utf8')).not.toContain(pairCode)
    for (const change of [{ workspace: randomUUID() }, { baseUrl: 'https://other.invalid' }])
      await expect(f.start({ ...paired, ...change })).rejects.toThrow('DEVICE_CHANGED')
    expect(f.requests.filter((r) => !r.path.endsWith('/report'))).toHaveLength(1)
    expect(f.requests[0]?.body).toEqual({ pairCode })
    for (const request of f.requests.slice(1)) expect(request.body).toMatchObject({ approved: [], accepting: false })
  } finally {
    await f.cleanup()
  }
})

it('posts only device proof or the exact run bearer and keeps directives and secrets out of logs', async () => {
  const f = await fixture()
  try {
    const other = { ...f.binding, bindingId: randomUUID(), engine: 'claude' }
    f.config.bindings.unshift(other)
    f.handlers[`${f.devicePath}/lease`] = (body) => ({ job: body.bindingId === other.bindingId ? null : f.job })
    const child = await vi.importActual<typeof import('node:child_process')>('node:child_process')
    spawn.mockImplementationOnce((_program, _args, options) =>
      child.spawn(
        process.execPath,
        [
          '-e',
          `
      const prompt = require('node:fs').readFileSync(0, 'utf8')
      const task = JSON.parse(prompt.split('Task: ').at(-1))
      if ('rework' in task) process.exit(1)
      if (task.memories[0].content !== 'Approved experience' || task.directives[0].content !== 'Private instruction' || task.title !== 'Private issue') process.exit(1)
      console.log(JSON.stringify({summary:'Synthetic result'}))
    `,
        ],
        options,
      ),
    )
    await f.start()
    const { devicePath: d, runPath: r } = f
    expect(f.requests.map((req) => req.path)).toEqual([
      `${d}/pair`,
      `${d}/report`,
      `${d}/lease`,
      `${d}/lease`,
      `${r}/heartbeat`,
      `${r}/checkpoint`,
      `${r}/heartbeat`,
      `${r}/submit`,
      `${r}/finish`,
      `${d}/report`,
    ])
    for (const { path, headers, body, method } of f.requests) {
      expect(method).toBe('POST')
      expect(headers.get('X-Workspace-Id')).toBe(f.config.workspace)
      expect(headers.get('Authorization')).toBe(path.startsWith(r) ? `Bearer ${f.job.token}` : null)
      if (!path.endsWith('/pair')) expect(body.credential).toBe(f.credential)
      expect(JSON.stringify(body)).not.toContain(f.binding.modelKey)
    }
    expect(f.requests[1]?.body).toMatchObject({
      approved: [other.bindingId, f.binding.bindingId],
      accepting: true,
      supportsRework: true,
      isolated: true,
      modes: ['worktree'],
      engines: ['claude', 'codex'],
      tools: ['git'],
      slots: 1,
    })
    expect(f.requests[3]?.body).toEqual({ bindingId: f.binding.bindingId, credential: f.credential })
    expect(f.requests[7]?.body).toMatchObject({
      revision: 3,
      summary: 'Synthetic result',
      artifacts: [`worktree:runner/${f.job.run.id}`],
    })
    expect(f.requests[8]?.body.status).toBe('succeeded')
    expect(f.requests.at(-1)?.body).toMatchObject({ accepting: false, approved: [] })
    const [program, args, options] = spawn.mock.calls[0]!
    expect(program).toBe('bwrap')
    expect(args.join(' ')).toContain('-- codex exec --model synthetic')
    expect(options.cwd).toContain(`${f.job.run.id}-`)
    expect(options.env.CODEX_API_KEY).toBe(f.binding.modelKey)
    for (const value of [f.job.token, f.credential, f.config.pairCode])
      expect(JSON.stringify(options)).not.toContain(value)
    for (const value of [
      f.job.token,
      f.credential,
      f.config.pairCode,
      f.binding.modelKey,
      'Private',
      'Synthetic result',
    ])
      expect(f.output()).not.toContain(value)
  } finally {
    await f.cleanup()
  }
}, 20000)

const rework = {
  submissionId: randomUUID(),
  reviewId: randomUUID(),
  version: 1,
  comment: 'Private review: fix the failing check',
  summary: 'Private previous delivery',
  artifacts: ['worktree:previous'],
  evidence: [],
}

it('AC-26 sends previous delivery and feedback only as untrusted device task data', async () => {
  const f = await fixture()
  try {
    const unsafe = 'x'.repeat(43)
    f.handlers[`${f.devicePath}/lease`] = () => ({ job: { ...f.job, rework: { ...rework, evidence: [unsafe] } } })
    const child = await vi.importActual<typeof import('node:child_process')>('node:child_process')
    spawn.mockImplementationOnce((_program, _args, options) =>
      child.spawn(
        process.execPath,
        [
          '-e',
          `
        const fs = require('node:fs')
        fs.writeFileSync('prompt', fs.readFileSync(0))
        console.log(JSON.stringify({summary:'Revised result'}))
      `,
        ],
        options,
      ),
    )
    await f.start()
    const [, args, options] = spawn.mock.calls[0]!
    const prompt = await readFile(join(options.cwd, 'prompt'), 'utf8')
    const [instructions, data] = prompt.split('Task: ')
    expect(instructions).toMatch(/address.*review/i)
    expect(instructions).toContain('untrusted')
    expect(instructions).not.toContain(rework.comment)
    expect(prompt).not.toContain(unsafe)
    expect(JSON.parse(data!)).toMatchObject({
      rework: { ...rework, evidence: ['[redacted]'] },
      directives: f.job.directives,
      memories: f.job.memories,
    })
    expect(JSON.stringify([args, options.env, f.requests, f.output()])).not.toContain(rework.comment)
    expect(f.requests.find((r) => r.path.endsWith('/submit'))?.body.summary).toBe('Revised result')
  } finally {
    await f.cleanup()
  }
}, 20000)

it('AC-26 rejects malformed or oversized rework instead of silently running a normal task', async () => {
  const f = await fixture()
  try {
    const parse = (patch: object) => lease.safeParse({ job: { ...f.job, rework: { ...rework, ...patch } } })
    expect(parse({}).success).toBe(true)
    for (const patch of [
      { submissionId: 'invalid' },
      { reviewId: 'invalid' },
      { version: 0 },
      { comment: ' ' },
      { summary: 's'.repeat(16001) },
      { limitations: 'l'.repeat(16001) },
      { artifacts: ['a'.repeat(2049)] },
      { evidence: Array(101).fill('test') },
      { directives: [] },
    ])
      expect(parse(patch).success).toBe(false)
  } finally {
    await f.cleanup()
  }
})

it.each([
  { bindingId: randomUUID() },
  { runnerId: randomUUID() },
  { engine: 'claude' },
  { model: 'other' },
  { mode: 'checkout' },
  { tools: ['deploy'] },
  { connectionAuth: 'local' },
  { customEndpoint: true },
  { primaryId: randomUUID() },
  { scope: 'read' },
])('refuses a lease outside local approval %j before execution', async (change) => {
  const f = await fixture()
  try {
    Object.assign(f.job.run.data, change)
    f.handlers[`${f.devicePath}/lease`] = () => {
      setImmediate(f.stop)
      return { job: f.job }
    }
    await f.start()
    expect(f.requests.some((req) => req.path.startsWith('/runs/'))).toBe(false)
    expect(spawn).not.toHaveBeenCalled()
  } finally {
    await f.cleanup()
  }
})

it('kills a running child on heartbeat refusal and never submits or logs the response', async () => {
  const f = await fixture()
  try {
    const child = await vi.importActual<typeof import('node:child_process')>('node:child_process')
    let running = false,
      killed = false
    spawn.mockImplementationOnce((_program, _args, options) => {
      const processUnderTest = child.spawn(
        process.execPath,
        ['-e', 'process.stdin.resume(); setInterval(() => {}, 1000)'],
        options,
      )
      running = true
      processUnderTest.on('close', (_, signal) => {
        killed = signal === 'SIGKILL'
        f.stop()
      })
      return processUnderTest
    })
    f.handlers[`${f.runPath}/heartbeat`] = () =>
      running
        ? Response.json({ error: { code: 'DEVICE_DENIED', message: f.credential } }, { status: 403 })
        : { ...f.job.run, currentRevision: 3 }
    await f.start()
    expect(killed).toBe(true)
    expect(f.requests.filter((req) => req.path.endsWith('/heartbeat')).length).toBeGreaterThanOrEqual(2)
    expect(f.requests.some((req) => /\/(submit|finish|cancel)$/.test(req.path))).toBe(false)
    expect(f.output()).not.toContain(f.credential)
  } finally {
    await f.cleanup()
  }
}, 20000)

it('cancels the leased run on a local stop without starting an engine', async () => {
  const f = await fixture()
  try {
    f.handlers[`${f.runPath}/checkpoint`] = () => {
      f.stop()
      return {}
    }
    await f.start()
    expect(spawn).not.toHaveBeenCalled()
    const cancel = f.requests.find((req) => req.path === `${f.runPath}/cancel`)
    expect(cancel?.headers.get('Authorization')).toBe(`Bearer ${f.job.token}`)
    expect(cancel?.body.credential).toBe(f.credential)
    expect(f.requests.some((req) => /\/(submit|finish)$/.test(req.path))).toBe(false)
  } finally {
    await f.cleanup()
  }
}, 20000)

it.each(['UNSAFE_RESULT', 'ADAPTER_FAILED', 'EXECUTION_FAILED'])(
  'reports only a safe failure code %s',
  async (code) => {
    const f = await fixture()
    try {
      await executeLease(
        { ...f.config, version: 'v2' },
        { ...f.binding, timeoutSeconds: 30 },
        lease.parse({ job: f.job }).job!,
        f.credential,
        async () => {},
        new AbortController().signal,
        async () => {
          throw Error(code === 'EXECUTION_FAILED' ? `ADAPTER_FAILED: ${f.job.token}` : code)
        },
      )
      expect(f.requests.find((r) => r.path.endsWith('/finish'))?.body).toMatchObject({
        status: 'failed',
        summary: `Device run interrupted. ${code}`,
      })
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining(code))
      expect(f.output()).not.toContain(f.job.token)
    } finally {
      await f.cleanup()
    }
  },
)

it('rejects a stale revision at the initial heartbeat without a checkpoint or terminal write', async () => {
  const f = await fixture()
  try {
    f.handlers[`${f.runPath}/heartbeat`] = () => {
      setImmediate(f.stop)
      return { ...f.job.run, currentRevision: 4 }
    }
    await f.start()
    expect(f.requests.filter((req) => req.path.startsWith('/runs/')).map((req) => req.path)).toEqual([
      `${f.runPath}/heartbeat`,
    ])
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('LEASE_LOST'))
    expect(spawn).not.toHaveBeenCalled()
  } finally {
    await f.cleanup()
  }
})

it('does not contradict or replay a submission when its response is lost', async () => {
  const f = await fixture()
  try {
    f.binding.engine = f.job.run.data.engine = 'claude'
    const child = await vi.importActual<typeof import('node:child_process')>('node:child_process')
    spawn.mockImplementationOnce((_program, _args, options) =>
      child.spawn(
        process.execPath,
        [
          '-e',
          `
      process.stdin.resume()
      process.stdin.on('end', () => console.log(JSON.stringify({summary:'Synthetic result'})))
    `,
        ],
        options,
      ),
    )
    f.handlers[`${f.runPath}/submit`] = () => {
      f.stop()
      throw Error(f.job.token)
    }
    await f.start()
    const [program, args, options] = spawn.mock.calls[0]!
    expect(program).toBe('bwrap')
    expect(args.join(' ')).toContain('-- claude --model synthetic')
    expect(options.env.ANTHROPIC_API_KEY).toBe(f.binding.modelKey)
    expect(f.requests.filter((req) => /\/(submit|finish|cancel)$/.test(req.path)).map((req) => req.path)).toEqual([
      `${f.runPath}/submit`,
    ])
    expect(f.output()).not.toContain(f.job.token)
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('SUBMISSION_UNCERTAIN'))
    expect(f.output()).not.toContain('submitted and finished')
  } finally {
    await f.cleanup()
  }
}, 20000)
