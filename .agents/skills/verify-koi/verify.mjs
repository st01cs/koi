#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import {
  appendFileSync,
  closeSync,
  copyFileSync,
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright'
import { visualImages } from './visual.mjs'

const root = resolve(import.meta.dirname, '../../..')
const [mode, ...features] = process.argv.slice(2)
const recipes = {
  runner: ['runner-flow.ts', 'auto-assignment.ts'],
  board: [],
  visual: [],
  jira: ['browser.ts', 'scenarios.ts', 'migration-behavior.ts'],
  delivery: ['entries.ts'],
  mobile: ['ops-browser.mjs'],
  upgrade: [],
  recovery: [],
  bot: ['bot-automation.ts', 'bot-flow.ts', 'bot-jira.ts', 'bot-browser.ts'],
}
const autoImages = [
  'auto-policy',
  'auto-waiting',
  'auto-progress',
  'auto-result',
  'auto-review',
  'review-request',
  'review-waiting',
  'review-rework',
  'review-blocked',
  'review-mobile',
  'review-history',
  'review-done',
]
const runnerImages = [
  'runner-selected-scope',
  'runner-workspace-scope',
  'runner-select',
  'runner-profiles',
  'runner-confirm',
  'runner-approval',
  'runner-capabilities',
  'runner-settings',
  'runner-grants',
  'runner-mobile',
  'runner-mobile-complete',
  'runner-mobile-settings',
]
const botImages = [
  'bot-automation',
  'bot-automation-history',
  'bot-jira-preview',
  'bot-jira-completed',
  'bot-profile',
  'bot-home',
  'bot-board',
  'bot-mobile',
  'bot-routing',
  'bot-chat',
  'bot-memory',
  'bot-activity',
  'bot-pending',
  'bot-approval',
  'bot-thread',
  'bot-thread-mobile',
]
const names = Object.keys(recipes)
const proofRoot = join(root, '.audit/verify-koi')
if (mode === 'audit') {
  assert.equal(features.length, 1, 'Expected a single run ID')
  const id = features[0]
  assert.match(id, /^run-[a-zA-Z0-9]{6}$/)
  const file = (name) => readFileSync(join(proofRoot, id, name))
  const rows = file('run.jsonl')
    .toString()
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
  const events = (event) => rows.filter((r) => r.event === event)
  const [ready] = events('READY'),
    clean = rows.at(-1)
  assert(
    ready && events('READY').length === 1 && clean.event === 'CLEAN' && clean.scratchRemoved && !events('FAIL').length,
    'Incomplete run',
  )
  assert.match(ready.build, /^[a-f0-9]{64}$/)
  for (const row of [...events('doctor'), ...events('restarted')]) {
    for (const key of ['build', 'workspace', 'url', 'postgres', 'pgPort'])
      assert.equal(row[key], ready[key], key + ' changed')
  }
  assert(
    events('restarted').some((r) => r.worker !== ready.worker && r.api !== ready.api),
    'Expected service restart',
  )
  const hasRunner = clean.passed.includes('runner')
  const hasVisual = clean.passed.includes('visual')
  const expected = names.filter((name) => (hasRunner || name !== 'runner') && (hasVisual || name !== 'visual')).sort()
  for (const list of [clean.passed, events('drive').map((r) => r.name), events('PASS').map((r) => r.name)])
    assert.deepEqual([...list].sort(), expected, 'Need all seven baseline scenarios on one build')
  for (const r of events('drive')) assert.equal(rows[rows.indexOf(r) - 1].event, 'doctor')
  for (const r of events('command')) assert.equal(r.exit, 0, r.command)
  const images = [
    ...botImages,
    ...(hasVisual ? visualImages : []),
    ...(hasRunner ? [...runnerImages, ...autoImages] : []),
    'board-before',
    'board-after',
    'board-reopened',
    'upgrade-verified',
    'upgrade-stale',
    'upgrade-refreshed',
    'jira-preview',
    'jira-completed',
    'jira-agent',
    'mobile-review',
    'mobile-stopped',
  ]
  for (const image of images) {
    const png = file(image + '.png')
    assert(png.length > 1024 && png.subarray(0, 8).toString('hex') === '89504e470d0a1a0a', image)
  }
  const stdout = (name) =>
    file(name + '.stdout')
      .toString()
      .trim()
  const summary = (name) => JSON.parse(stdout(name).split('\n').at(-1))
  const copy = summary('bot-upgrade-check'),
    snapshot = summary('recovery-snapshot'),
    restart = summary('recovery-restart')
  assert(copy.verified && copy.retry && copy.rollback && copy.driftRejected && copy.legacy === 7)
  assert(
    snapshot.restored &&
      snapshot.credentialsReset &&
      snapshot.devicePaired &&
      snapshot.attachmentBytes > 0 &&
      snapshot.erased === 1 &&
      restart.restart,
  )
  if (hasRunner) {
    checkRunner(stdout('runner-runner-flow.ts'))
    checkAssignment(stdout('runner-auto-assignment.ts'))
  }
  const flow = stdout('bot-bot-flow.ts')
  for (let i = 1; i <= 8; i++) assert(flow.includes('B' + i), 'Missing Bot slice ' + i)
  const pending = summary('bot-bot-flow.ts')
  assert.deepEqual(pending.entries, ['REST', 'CLI', 'MCP stdio', 'MCP HTTP'])
  assert.equal(pending.duplicate, 'ALREADY_RESOLVED')
  const rules = summary('bot-bot-automation.ts')
  assert(rules.archivedVersion === 5 && rules.memberReadOnly)

  assert(
    rules.ordinaryBots === 0 && rules.retried && rules.comments === 1 && rules.denied === 'AUTOMATION_ACTION_DENIED',
  )
  const jira = summary('bot-bot-jira.ts')
  assert.equal(jira.historicalEffects, 0)
  assert.equal(jira.ruleActions, 1)
  assert.equal(summary('bot-bot-browser.ts').homeVersion, 2)
  console.log(
    JSON.stringify({
      id,
      build: ready.build,
      passed: clean.passed,
      images: images.length,
      localEvidence: true,
      release: false,
      requires: [
        'AC-01..46 + AC-BOT-01..30 + AC-RUN-01..24 same-build acceptance',
        'Jira Cloud/DC CSV/API',
        'real engines and physical devices',
        'AC-46 load',
        'independent team and AC-47 review',
      ],
    }),
  )
  process.exit(0)
}
const valid = (name) => Object.hasOwn(recipes, name)
if (
  !(
    (['launch', 'load', 'import-scale'].includes(mode) && !features.length) ||
    (mode === 'run' && features.length && features.every(valid))
  )
) {
  console.error(`Usage: verify.mjs audit run-ID | load | import-scale | launch | run <${names.join('|')}> ...`)
  process.exit(2)
}
assert(Number(process.versions.node.split('.')[0]) >= 26, 'Node 26 required')
assert(process.getuid() !== 0, 'Run PostgreSQL as a non-root user')
process.umask(0o077)
const host = '127.0.0.1'
const node = process.execPath
const mac = '/Applications/Chromium.app/Contents/MacOS/Chromium'
const exe = process.env.CHROMIUM || (existsSync(mac) ? mac : chromium.executablePath())
assert(existsSync(exe), 'Run pnpm exec playwright install chromium or set CHROMIUM')
mkdirSync(proofRoot, { recursive: true })
const proof = mkdtempSync(join(proofRoot, 'run-'))
const cwd = mkdtempSync(join(tmpdir(), 'koi-verify-'))
const path = (name) => join(cwd, name)
const read = (name) => readFileSync(path(name), 'utf8')
const env = {
  PATH: process.env.PATH,
  HOME: cwd,
  TMPDIR: path('tmp'),
  LANG: 'C',
  CHROMIUM: exe,
  CLI_HOME: path('cli'),
  DEMO_FILE: path('seed.json'),
  FILE_ROOT: path('files'),
}
const children = []
const done = new Set()
let recover,
  botCopy,
  legacyCopy,
  demo,
  pg,
  api,
  worker,
  build,
  input,
  interrupted = false
function record(event, data = {}) {
  appendFileSync(join(proof, 'run.jsonl'), JSON.stringify({ time: new Date().toISOString(), event, ...data }) + '\n')
  console.log(event, JSON.stringify(data))
}
function redact(text) {
  for (const value of [demo?.password, demo?.token, demo?.agent]) if (value) text = text.replaceAll(value, '[redacted]')
  return text
    .replace(/[a-z0-9_-]{40,}/gi, '[redacted]')
    .replace(/postgresql:\/\/\S+|Bearer \S+|[a-f0-9]{40,}/gi, '[redacted]')
}
function run(cmd, args, extra = {}, output) {
  const r = spawnSync(cmd, args, {
    cwd,
    env: { ...env, ...extra },
    encoding: 'utf8',
    timeout: mode === 'load' || output === 'visual' ? 600000 : mode === 'import-scale' ? 2500000 : 150000,
    maxBuffer: 8 * 1024 * 1024,
  })
  const command = [cmd === node ? 'node' : cmd, ...args].join(' ')
  if (output) record('command', { command, exit: r.status, signal: r.signal })
  if ((['load', 'import-scale'].includes(mode) || output === 'visual') && output && r.status !== 0)
    writeFileSync(join(proof, output + '.stdout'), redact(r.stdout ?? ''))
  if (r.status !== 0) {
    if (output === 'visual') writeFileSync(join(proof, 'visual.stderr'), redact(r.stderr ?? ''))
    const line =
      r.stderr?.split('\n').find((s) => /^(?:[A-Za-z]*Error|FATAL|error:|failed|not found)/i.test(s)) ??
      r.error?.code ??
      r.signal
    throw Error(`${command} failed (${r.status}): ${line}`)
  }
  if (output) {
    writeFileSync(join(proof, output + '.stdout'), redact(r.stdout))
    writeFileSync(join(proof, output + '.stderr'), redact(r.stderr))
  }
  return r.stdout
}
async function port() {
  const socket = createServer()
  await new Promise((ok, fail) => socket.once('error', fail).listen(0, host, ok))
  const n = socket.address().port
  await new Promise((ok) => socket.close(ok))
  return String(n)
}
function start(name, cmd, args) {
  const fd = openSync(path(name + '.log'), 'w')
  const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', fd, fd] })
  closeSync(fd)
  child.finished = new Promise((resolve) => child.once('close', resolve))
  child.on('error', (e) => {
    child.failure = e.code
  })
  children.push(child)
  return child
}
function alive(child) {
  return child.pid && !child.failure && child.exitCode === null && !child.signalCode
}
function owns(child, port) {
  assert(alive(child), 'service exited')
  const pid = execFileSync(
    'lsof',
    ['-nP', '-a', '-p', String(child.pid), `-iTCP@${host}:${port}`, '-sTCP:LISTEN', '-t'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  )
  assert.equal(pid.trim(), String(child.pid))
}
async function ready(child, name, match) {
  for (let i = 0; i < 200; i++) {
    assert(!interrupted, 'interrupted')
    const log = read(name + '.log')
    if (!alive(child))
      throw Error(
        `${name} exited: ${child.failure ?? log.split('\n').find((l) => /Error|FATAL|ERROR|PANIC/.test(l)) ?? 'startup failed'}`,
      )
    if (log.includes(match)) return
    await sleep(100)
  }
  throw Error(`${name} did not report ${match}`)
}
function fingerprint() {
  const hash = createHash('sha256')
  for (const dir of ['dist', 'apps/web/dist'])
    for (const file of readdirSync(path(dir), { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name))
      .sort())
      hash.update(file.slice(cwd.length)).update(readFileSync(file))
  for (const sql of globSync(['apps/api/**/*.sql', 'modules/**/*.sql'], { cwd }).sort())
    hash.update(sql).update(readFileSync(path(sql)))
  return hash.digest('hex')
}
function request(route, token, { headers, body } = {}) {
  return fetch(env.API_URL + route, {
    redirect: 'error',
    signal: AbortSignal.timeout(4000),
    headers: {
      ...(token && { Authorization: `Bearer ${token}`, 'X-Workspace-Id': demo.workspace }),
      ...(body && { 'Content-Type': 'application/json' }),
      ...headers,
    },
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
  })
}
async function get(route, token) {
  const res = await request(route, token)
  assert.equal(res.status, 200, `GET ${route}: ${res.status}`)
  return route === '/' ? res.text() : res.json()
}
async function doctor() {
  owns(pg, env.PGPORT)
  owns(api, env.PORT)
  assert(alive(worker) && read('worker.log').includes('worker ready'), 'worker unavailable')
  assert.equal(fingerprint(), build, 'local build changed')
  assert.equal((await get('/api/v1/health')).status, 'ok')
  assert.equal((await get('/api/v1/openapi.json')).info.title, 'koi')
  assert.equal(await get('/'), read('apps/web/dist/index.html'))
  for (const [role, token] of [
    ['human', demo.token],
    ['agent', demo.agent],
  ]) {
    const me = await get('/api/v1/me', token)
    assert.equal(me.workspace.id, demo.workspace)
    assert.equal(me.actor.type, role)
  }
  assert.equal((await get('/api/v1/issues/ORB-8', demo.agent)).projectId, demo.project)
  return {
    url: env.API_URL,
    pgPort: env.PGPORT,
    api: api.pid,
    worker: worker.pid,
    postgres: pg.pid,
    build,
    workspace: demo.workspace,
  }
}
async function launch() {
  record('starting', { proof, cwd })
  mkdirSync(path('tmp'))
  for (const bin of ['initdb', 'postgres']) assert.match(run(bin, ['--version']), /PostgreSQL\) 18\./)
  for (const folder of ['apps', 'modules', 'packages', 'tooling', 'packaging'])
    cpSync(join(root, folder), path(folder), {
      recursive: true,
      filter: (src, dest) => !['node_modules', 'dist'].includes(basename(dest)) && !basename(src).startsWith('.'),
    })
  for (const file of ['package.json', 'tsconfig.json']) copyFileSync(join(root, file), path(file))
  symlinkSync(join(root, 'node_modules'), path('node_modules'), 'dir')
  mkdirSync(path('apps/web/node_modules'))
  run(node, ['--import', 'tsx', 'tooling/build.ts'])
  run(node, ['node_modules/vite/bin/vite.js', 'build', 'apps/web'])
  build = fingerprint()
  const secret = () => randomBytes(32).toString('hex')
  const admin = secret()
  env.PGPORT = await port()
  const db = `@${host}:${env.PGPORT}/postgres`
  writeFileSync(path('pw'), admin + '\n')
  run('initdb', ['-D', 'pg', '-U', 'admin', '-A', 'scram-sha-256', '--pwfile=pw', '--no-locale', '-E', 'UTF8'])
  rmSync(path('pw'))
  pg = start('postgres', 'postgres', ['-D', 'pg', '-p', env.PGPORT, '-h', host, '-c', 'unix_socket_directories='])
  await ready(pg, 'postgres', 'ready to accept connections')
  owns(pg, env.PGPORT)
  const PORT = await port(),
    url = `http://${host}:${PORT}`
  Object.assign(env, {
    PORT,
    HOST: host,
    API_URL: url,
    WEB_URL: url,
    APP_URL: url,
    DATABASE_URL: `postgresql://app:${secret()}${db}`,
    BETTER_AUTH_SECRET: secret(),
  })
  const adminUrl = `postgresql://admin:${admin}${db}`
  run(node, ['dist/migrate.js'], { ADMIN_DATABASE_URL: adminUrl })
  recover = async () => {
    const tools = process.env.PGTOOLS ? { PGTOOLS: process.env.PGTOOLS } : {}
    const libraries = process.env.KOI_PG_LIB ? { DYLD_LIBRARY_PATH: process.env.KOI_PG_LIB } : {}
    const runner = ['--import', 'tsx', 'tooling/bot-recovery.ts']
    run(node, [...runner, 'snapshot'], { ...tools, ...libraries, KOI_TEST_ADMIN_URL: adminUrl }, 'recovery-snapshot')
    for (const child of [api, worker]) {
      child.kill('SIGTERM')
      await child.finished
    }
    api = start('api', node, ['dist/api.js'])
    worker = start('worker', node, ['dist/worker.js'])
    await ready(api, 'api', 'API ' + url)
    await ready(worker, 'worker', 'worker ready')
    record('restarted', await doctor())
    run(node, [...runner, 'restart'], {}, 'recovery-restart')
  }
  botCopy = () =>
    run(
      node,
      ['--import', 'tsx', 'tooling/bot-upgrade-check.ts'],
      { KOI_TEST_ADMIN_URL: adminUrl },
      'bot-upgrade-check',
    )
  legacyCopy = () =>
    run(node, ['--import', 'tsx', 'tooling/upgrade-behavior.ts'], { KOI_TEST_ADMIN_URL: adminUrl }, 'upgrade-legacy')
  api = start('api', node, ['dist/api.js'])
  worker = start('worker', node, ['dist/worker.js'])
  await ready(api, 'api', 'API ' + url)
  await ready(worker, 'worker', 'worker ready')
  owns(api, PORT)
  run(node, ['--import', 'tsx', 'tooling/seed.ts'])
  demo = JSON.parse(read('seed.json'))
  const info = await doctor()
  assert.equal((await get('/api/v1/issues?projectId=' + demo.project, demo.token)).total, 16)
  record('READY', info)
}
async function withWeb(drivePage) {
  const browser = await chromium.launch({
    executablePath: exe,
    env,
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  })
  try {
    const page = await browser.newPage({ viewport: { width: 1480, height: 950 }, locale: 'zh-CN' })
    page.setDefaultTimeout(9000)
    const id = (s) => page.getByTestId(s)
    async function capture(name) {
      await page.screenshot({ path: join(proof, name + '.png') })
      writeFileSync(join(proof, name + '.aria.txt'), await page.locator('body').ariaSnapshot())
    }
    await page.goto(env.WEB_URL)
    await page.fill('[name=email]', demo.email)
    await page.fill('[name=password]', demo.password)
    await id('auth-submit').click()
    await drivePage({ page, id, capture })
  } finally {
    await browser.close()
  }
}
async function board() {
  const route = '/api/v1/issues/ORB-8'
  const before = await get(route, demo.agent)
  assert.equal(before.status, 'In Progress', 'ORB-8 must start in In Progress')
  await withWeb(async ({ page, id, capture }) => {
    await id('lane-In Progress').getByTestId('issue-ORB-8').click()
    const status = id('issue-status')
    assert.equal(await status.inputValue(), before.status)
    await capture('board-before')
    record('board.change', {
      entry: 'Web · issue-ORB-8 → issue-status',
      id: before.id,
      from: before.status,
      to: 'In Review',
      version: before.version,
    })
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith('/issues/' + before.id)),
      status.selectOption('In Review'),
    ])
    assert.equal(response.status(), 200)
    const saved = await response.json()
    assert.equal(saved.id, before.id)
    assert.equal(saved.status, 'In Review')
    assert.equal(saved.version, before.version + 1)
    record('board.patch', { http: response.status(), status: saved.status, version: saved.version })
    await id('detail-close').click()
    await id('lane-In Review').getByTestId('issue-ORB-8').waitFor()
    await page.reload()
    await id('lane-In Review').getByTestId('issue-ORB-8').waitFor()
    assert.equal(await id('lane-In Progress').getByTestId('issue-ORB-8').count(), 0)
    await capture('board-after')
    await id('nav-list').click()
    await id('issue-ORB-8').click()
    assert.equal(await status.inputValue(), 'In Review')
    await capture('board-reopened')
    const rest = await get(route, demo.agent)
    const cli = JSON.parse(
      run(
        node,
        ['dist/cli.js', 'issue', 'get', 'ORB-8', '--json', '--fields', 'id,key,status,version'],
        { API_TOKEN: demo.agent, WORKSPACE_ID: demo.workspace },
        'board-cli',
      ),
    )
    const expected = { id: before.id, key: 'ORB-8', status: 'In Review', version: saved.version }
    assert.deepEqual(cli, expected)
    for (const key of Object.keys(expected)) assert.equal(rest[key], expected[key])
    record('board.readback', { entry: 'reload → list → REST + CLI as Atlas', ...expected })
  })
}
async function upgrade() {
  const { apiVersion, identityModel, stage, capabilities, legacyWrites } = await get('/api/v2/capabilities')
  assert.equal(apiVersion, 'v2')
  assert.equal(identityModel, 'bot')
  assert.equal(stage, 'live')
  assert(capabilities.includes('bots'))
  assert(capabilities.includes('upgrade-preview'))
  assert.equal(legacyWrites, true, 'Expected a normal seeded instance, not a frozen upgrade copy')
  const spec = await get('/api/v2/openapi.json')
  assert.equal(spec.info.title, 'koi')
  assert(spec.servers.some((server) => server.url === '/api/v2'))
  for (const route of ['/capabilities', '/upgrade/plan', '/upgrade/verify'])
    assert(spec.paths[route]?.get?.responses[200], `Missing v2 GET ${route}`)
  assert(spec.components.schemas.UpgradePlan)
  record('upgrade.contract', { apiVersion, identityModel, stage, legacyWrites, version: spec.info.version })

  const planRoute = '/api/v2/upgrade/plan?target=bot-model'
  const verifyRoute = (plan) => '/api/v2/upgrade/verify?planId=' + plan.planId
  async function checkPlan(phase) {
    const plan = await get(planRoute, demo.token)
    assert.equal(plan.workspaceId, demo.workspace)
    assert.match(plan.planId, /^[0-9a-f]{64}$/)
    assert.equal(plan.target, 'bot-model')
    assert.equal(plan.status, plan.findings.some((f) => f.severity === 'blocker') ? 'blocked' : 'ready')
    assert(plan.identities.some((i) => i.name === 'Atlas' && i.action === 'preserve'))
    assert(plan.identities.some((i) => i.action === 'system'))
    assert.deepEqual(await get(verifyRoute(plan), demo.token), plan, 'REST verify differs from plan')
    for (const args of [['plan', '--target', 'bot-model'], ['check'], ['verify', '--plan', plan.planId]]) {
      const output = run(
        node,
        ['dist/cli.js', 'upgrade', ...args, '--json'],
        { API_TOKEN: demo.token, WORKSPACE_ID: demo.workspace },
        `upgrade-${phase}-${args[0]}`,
      )
      assert.deepEqual(JSON.parse(output), plan, `CLI upgrade ${args[0]} differs from REST`)
    }
    record('upgrade.plan', { phase, planId: plan.planId, status: plan.status, totals: plan.totals })
    return plan
  }
  async function denied(route, token, headers, status, code) {
    const res = await request(route, token, { headers })
    assert.equal(res.status, status, `GET ${route}: expected ${code}, got HTTP ${res.status}`)
    assert.equal((await res.json()).error.code, code)
    record('upgrade.denied', { route, role: token === demo.agent ? 'agent' : 'human', status, code })
  }
  legacyCopy()
  const deadline = Date.now() + 15000
  while ((await get(planRoute, demo.token)).totals.jobs < 7) {
    assert(Date.now() < deadline, 'Worker has not queued the seven seeded Agent assignments')
    await sleep(200)
  }
  const before = await checkPlan('initial')
  const otherSpace = randomUUID()
  for (const route of [planRoute, verifyRoute(before)]) {
    await denied(route, demo.agent, {}, 403, 'FORBIDDEN')
    await denied(route, demo.token, { 'X-Workspace-Id': otherSpace }, 403, 'WORKSPACE_DENIED')
    await denied(route, demo.token, { 'x-koi-api-version': 'v1' }, 409, 'API_VERSION_UNSUPPORTED')
    await denied(route, demo.token, { 'x-koi-identity-model': 'agent' }, 409, 'API_VERSION_UNSUPPORTED')
  }

  await withWeb(async ({ page, id, capture }) => {
    async function checkDisplayedPlan(plan, step) {
      const displayed = await id('upgrade-plan-id').textContent()
      const actual = /^[0-9a-f]{64}$/.test(displayed) ? displayed.slice(0, 12) : 'missing or malformed ID'
      assert.equal(
        displayed,
        plan.planId,
        `Settings ${step}: expected REST plan ${plan.planId.slice(0, 12)}, saw ${actual}`,
      )
    }
    async function clickVerify(plan) {
      const [response] = await Promise.all([
        page.waitForResponse((r) => r.request().method() === 'GET' && r.url() === env.API_URL + verifyRoute(plan)),
        id('upgrade-verify').click(),
      ])
      return response
    }
    async function verifyPreview(plan, phase) {
      await id('upgrade-preview').waitFor()
      await checkDisplayedPlan(plan, `${phase} before verify`)
      const response = await clickVerify(plan)
      assert.equal(response.status(), 200, `Settings ${phase} verify returned HTTP ${response.status()}`)
      assert.deepEqual(await response.json(), plan, `Settings ${phase} verify response differs from REST`)
      await id('upgrade-verified').waitFor()
      await checkDisplayedPlan(plan, `${phase} after verify`)
      await capture(phase === 'initial' ? 'upgrade-verified' : 'upgrade-refreshed')
      record('upgrade.verified', { phase, planId: plan.planId })
    }
    await id('nav-settings').click()
    await id('upgrade-open').click()
    await verifyPreview(before, 'initial')

    const name = 'B0 Preview Probe'
    const created = await request('/api/v1/agents', demo.token, { body: { name } })
    assert.equal(created.status, 200, `POST /api/v1/agents: ${created.status}`)
    const { actor } = await created.json()
    record('upgrade.change', { actorId: actor.id, planId: before.planId })
    await denied(verifyRoute(before), demo.token, {}, 409, 'UPGRADE_PLAN_STALE')
    const cli = spawnSync(node, ['dist/cli.js', 'upgrade', 'verify', '--plan', before.planId, '--json'], {
      cwd,
      env: { ...env, API_TOKEN: demo.token, WORKSPACE_ID: demo.workspace },
      encoding: 'utf8',
      timeout: 10000,
    })
    assert.equal(cli.status, 4, 'Expected CLI conflict exit code')
    const { error } = JSON.parse(cli.stderr)
    assert.equal(error.code, 'UPGRADE_PLAN_STALE')
    record('upgrade.cli-stale', { exit: cli.status, code: error.code })
    const stale = await clickVerify(before)
    assert.equal(stale.status(), 409)
    assert.equal((await stale.json()).error.code, 'UPGRADE_PLAN_STALE')
    await id('upgrade-stale').waitFor()
    await id('upgrade-verified').waitFor({ state: 'hidden' })
    await capture('upgrade-stale')

    await id('upgrade-refresh').click()
    const after = await checkPlan('refreshed')
    assert.notEqual(after.planId, before.planId)
    assert.equal(after.totals.legacyAgents, before.totals.legacyAgents + 1)
    assert(after.identities.some((i) => i.actorId === actor.id && i.name === name && i.action === 'preserve'))
    await verifyPreview(after, 'refreshed')
  })
}
function checkAssignment(output) {
  const r = JSON.parse(output.trim().split('\n').at(-1))
  assert(r.synthetic && r.release === false && r.background && r.includePending)
  assert(r.agentId && r.botId && r.runnerId && r.projectId && r.wakeId && r.runId)
  assert.equal(r.assignmentMode, 'execute')
  assert.equal(r.level, 2)
  assert.equal(r.waitingReason, 'BACKGROUND_DENIED')
  assert.deepEqual(r.workflow, ['To Do', 'In Progress', 'In Review', 'In Review'])
  assert.deepEqual([r.before, r.after, r.acceptOnly], ['pending', 'accepted', 'accepted'])
  assert.deepEqual([r.runs, r.submissions, r.notifyRuns, r.acceptOnlyRuns], [1, 1, 0, 0])
  assert.deepEqual(r.rework, {
    workflow: ['In Progress', 'In Review', 'Done'],
    runs: 2,
    submissions: 2,
    reviews: 2,
    context: 1,
    verified: true,
  })
  assert.deepEqual(r.manualPosts, { accept: 0, dispatch: 0 })
}
function checkRunner(output) {
  const result = JSON.parse(output.trim().split('\n').at(-1))
  assert.deepEqual(result.entries, ['Web', 'REST', 'CLI', 'MCP stdio'])
  assert(result.synthetic && result.agentId && result.paused && result.detached && result.release === false)
  assert(result.mobile && result.localApproval && result.restored)
  assert.deepEqual(result.scopedProjects, { selected: 2, expanded: 3, revoked: 0 })
  assert.equal(result.before, 'LOCAL_APPROVAL_REQUIRED')
  assert.equal(result.rejected, 'PROFILE_CHANGED')
  assert.equal(result.linkPaused, 'PAUSED')
  assert.equal(result.localPause, 'DEVICE_REFUSED')
  const { grants } = result
  assert(grants.selfGrantRejected && grants.created && grants.resumed)
  assert.deepEqual(grants.partial, ['device'])
  assert.equal(grants.approval, 'approved')
  assert(result.capabilities.chat && !result.capabilities.push)
}
function keepScreenshot(source, target = source) {
  const files = globSync(`.audit/screenshots/run-*/${source}.png`, { cwd })
  assert.equal(files.length, 1, `Expected one ${source} screenshot in the isolated run`)
  copyFileSync(path(files[0]), join(proof, target + '.png'))
}
async function drive(name) {
  assert(valid(name), `Expected drive ${names.join('|')}`)
  assert(!done.has(name), 'Use a fresh launch for a repeated feature')
  record('doctor', await doctor())
  record('drive', { name })
  if (name === 'visual') {
    copyFileSync(join(import.meta.dirname, 'visual.mjs'), path('tooling/visual.mjs'))
    run(node, ['--import', 'tsx', 'tooling/visual.mjs'], { VISUAL_PROOF: proof }, 'visual')
    for (const image of visualImages) {
      assert(existsSync(join(proof, image + '.png')), image)
      assert(readFileSync(join(proof, image + '.aria.txt'), 'utf8').trim(), image)
    }
    record('visual.evidence', { images: visualImages.length })
  }
  if (name === 'board') await board()
  if (name === 'upgrade') await upgrade()
  if (name === 'bot') botCopy()
  if (name === 'recovery') await recover()
  for (const file of recipes[name]) {
    const output = run(node, ['--import', 'tsx', 'tooling/' + file], {}, `${name}-${file}`)
    if (file === 'entries.ts')
      assert.deepEqual(
        output
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l).mode),
        ['rest', 'cli', 'mcp', 'mixed'],
      )
    if (file === 'auto-assignment.ts') {
      checkAssignment(output)
      if (process.platform === 'darwin') {
        const proof = output.split('\n').find(line => line.includes('"scenario":"self-development"'))
        assert(proof)
        const code = JSON.parse(proof)
        assert(code.synthetic && code.restored && code.receipt && code.merged === false)
        assert.deepEqual(code.versions, [1,2])
        assert.deepEqual(code.history, ['failed','pending','passed'])
        assert.equal(code.blocked, 'EXACT_RESTORE_UNSUPPORTED')
        keepScreenshot('self-development-evidence')
      }
      for (const image of autoImages) keepScreenshot(image)
    }
    if (file === 'runner-flow.ts') {
      checkRunner(output)
      for (const image of runnerImages) keepScreenshot(image)
    }
    if (file === 'bot-browser.ts') for (const image of botImages) keepScreenshot(image)
    if (file === 'browser.ts')
      for (const image of ['jira-preview', 'jira-completed', 'jira-agent']) keepScreenshot(image)
    if (file === 'ops-browser.mjs') {
      keepScreenshot('ops-mobile', 'mobile-review')
      keepScreenshot('ops-stopped', 'mobile-stopped')
    }
  }
  assert(!interrupted, 'interrupted')
  done.add(name)
  record('PASS', { name })
}
async function session() {
  input = createInterface({ input: process.stdin, terminal: false })
  console.log(`Commands: doctor | drive ${names.join(' | drive ')} | cleanup`)
  for await (const line of input) {
    const command = line.trim()
    if (command === 'cleanup') return
    if (command === 'doctor') record('doctor', await doctor())
    else if (command.startsWith('drive ')) await drive(command.slice(6))
    else if (command) console.log('Unknown command. Use doctor, drive <feature>, cleanup.')
  }
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
  process.on(signal, () => {
    interrupted = true
    process.exitCode = 1
    input?.close()
  })
try {
  await launch()
  assert(!interrupted, 'interrupted')
  if (mode === 'import-scale') {
    record('doctor', await doctor())
    record('drive', { name: mode })
    const output = run(node, ['--import', 'tsx', 'tooling/import-scale.ts'], { KOI_LOAD: 'import' }, mode)
    const rounds = output
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    assert(
      rounds.length === 2 &&
        rounds.every(
          (r) => r.version === 'v2' && r.rows === 10000 && r.relationships === 9000 && !r.failed && !r.conflicts,
        ),
    )
    for (const result of rounds) record('measured', result)
    done.add(mode)
    record('PASS', { name: mode })
  } else if (mode === 'load') {
    record('doctor', await doctor())
    record('drive', { name: 'load' })
    const output = run(node, ['--import', 'tsx', 'tooling/bot-load.ts'], { KOI_LOAD: 'synthetic' }, 'load')
    const result = JSON.parse(output.trim().split('\n').at(-1))
    record('measured', result)
    assert(result.thresholdsMet, 'load thresholds missed; inspect load.stdout')
    done.add('load')
    record('PASS', { name: 'load' })
  } else if (mode === 'launch') await session()
  else for (const name of features) await drive(name)
} catch (error) {
  const reason = redact(error.message.split('\n')[0])
  record('FAIL', { reason })
  process.exitCode = 1
} finally {
  input?.close()
  for (const child of children.reverse())
    if (alive(child)) {
      child.kill(child === pg ? 'SIGINT' : 'SIGTERM')
      const timer = setTimeout(() => child.kill('SIGKILL'), 8000)
      await child.finished
      clearTimeout(timer)
    }
  rmSync(cwd, { recursive: true, force: true })
  record('CLEAN', { proof, passed: [...done], scratchRemoved: !existsSync(cwd) })
}
