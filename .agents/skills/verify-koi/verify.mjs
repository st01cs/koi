#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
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
  readFileSync,
  readdirSync,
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

const root = resolve(import.meta.dirname, '../../..')
const [mode, ...features] = process.argv.slice(2)
const recipes = {
  board: [],
  jira: ['browser.ts', 'scenarios.ts', 'migration-behavior.ts'],
  delivery: ['entries.ts'],
  mobile: ['ops-browser.mjs'],
}
const valid = (name) => Object.hasOwn(recipes, name)
if (!((mode === 'launch' && !features.length) || (mode === 'run' && features.length && features.every(valid)))) {
  console.error('Usage: verify.mjs launch | run board [jira delivery mobile]')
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
const proofRoot = join(root, '.audit/verify-koi')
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
let demo,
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
  return text.replace(/postgresql:\/\/\S+|Bearer \S+|[a-f0-9]{40,}/gi, '[redacted]')
}
function run(cmd, args, extra = {}, output) {
  const r = spawnSync(cmd, args, {
    cwd,
    env: { ...env, ...extra },
    encoding: 'utf8',
    timeout: 150000,
    maxBuffer: 8 * 1024 * 1024,
  })
  const command = [cmd === node ? 'node' : cmd, ...args].join(' ')
  if (output) record('command', { command, exit: r.status, signal: r.signal })
  if (r.status !== 0) {
    const line =
      r.stderr?.split('\n').find((s) => /Error|FATAL|error:|failed|not found/i.test(s)) ?? r.error?.code ?? r.signal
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
  return hash.digest('hex')
}
async function get(route, token) {
  const res = await fetch(env.API_URL + route, {
    redirect: 'error',
    signal: AbortSignal.timeout(4000),
    headers: token ? { Authorization: `Bearer ${token}`, 'X-Workspace-Id': demo.workspace } : {},
  })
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
  for (const folder of ['apps', 'modules', 'packages', 'tooling'])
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
  run(node, ['dist/migrate.js'], { ADMIN_DATABASE_URL: `postgresql://admin:${admin}${db}` })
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
async function board() {
  const route = '/api/v1/issues/ORB-8'
  const before = await get(route, demo.agent)
  assert.equal(before.status, 'In Progress', 'ORB-8 must start in In Progress')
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
  } finally {
    await browser.close()
  }
}
function keepScreenshot(source, target = source) {
  const files = globSync(`.audit/screenshots/run-*/${source}.png`, { cwd })
  assert.equal(files.length, 1, `Expected one ${source} screenshot in the isolated run`)
  copyFileSync(path(files[0]), join(proof, target + '.png'))
}
async function drive(name) {
  assert(valid(name), 'Expected drive board|jira|delivery|mobile')
  assert(!done.has(name), 'Use a fresh launch for a repeated feature')
  record('doctor', await doctor())
  record('drive', { name })
  if (name === 'board') await board()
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
  console.log('Commands: doctor | drive board | drive jira | drive delivery | drive mobile | cleanup')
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
  if (mode === 'launch') await session()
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
