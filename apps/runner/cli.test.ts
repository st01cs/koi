import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createServer as httpsServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { definition } from './service.ts'

let home: string, state: string, bin: string
const children = new Set<ReturnType<typeof spawn>>()
beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), 'koi-cli-')))
  state = join(home, 'state')
  bin = join(home, 'bin')
  for (const path of [state, bin]) await mkdir(path, { mode: 0o700 })
  await writeFile(join(state, 'sources.json'), JSON.stringify({ directories: [bin] }), { mode: 0o600 })
  await build({
    entryPoints: ['apps/runner/cli.ts'],
    format: 'esm',
    target: 'node26',
    platform: 'node',
    bundle: true,
    outfile: join(home, 'cli.mjs'),
  })
})
afterEach(async () => {
  for (const child of children) child.kill('SIGTERM')
  await Promise.all([...children].map((child) => once(child, 'close')))
  await rm(home, { recursive: true, force: true })
})
const account = randomUUID()
function cli(args: string[], input = '') {
  const child = spawn(process.execPath, [join(home, 'cli.mjs'), ...args], {
    cwd: home,
    env: { HOME: home, KOI_RUNNER_HOME: state, PATH: '/usr/bin:/bin', CODEX_API_KEY: account },
  })
  children.add(child)
  let out = ''
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk) => {
      out += chunk
    })
  child.stdin.end(input)
  return once(child, 'close').then(([code]) => {
    children.delete(child)
    return { code, out }
  })
}
it('AC-RUN-03/06/16 keeps local pauses independent of empty scans and hides expired inventory', async () => {
  expect((await cli(['pause', '--minutes', '30'])).code).toBe(0)
  expect(JSON.parse((await cli(['scan'])).out).profiles).toEqual([])
  expect(JSON.parse((await cli(['status'])).out)).toMatchObject({
    service: false,
    paired: false,
    paused: expect.any(String),
  })
  await writeFile(join(state, 'inventory.json'), JSON.stringify({ profiles: [], scannedAt: new Date(0).toISOString() }))
  expect(JSON.parse((await cli(['agents'])).out).inventory).toBeNull()
  await cli(['resume'])
  expect(JSON.parse((await cli(['status'])).out).paused).toBeNull()
  expect((await cli(['connect', '--url', 'http://invalid.example'])).code).not.toBe(0)
  expect(definition('darwin', '/a&b', ['/space path/runner'])).toContain('<string>/a&amp;b</string>')
  expect(definition('linux', '/a%b', ['/space path/runner'])).toContain('ExecStart=:"/space path/runner" "run"')
  expect(() => definition('linux', '/home\nExecStart=x', ['/runner'])).toThrow()
}, 15000)

it('AC-RUN-04/14/17/18 pairs once, recovers lost rotation, gates chat and leases on local approval and stops on revocation', async () => {
  await writeFile(
    join(bin, 'codex'),
    `#!/bin/sh
[ "$1" = --version ] && { echo 1.2.3;exit 0; }
[ "$1" = exec ] && [ -n "$CODEX_API_KEY" ] && [ -z "$KOI_RUNNER_HOME" ] || exit 1
case "$*" in *--model*) exit 2;; esac
if grep -q 'chat-fixture'; then printf '{"summary":"reply"}';else echo saved > artifact;printf '{"summary":"work"}';fi`,
    { mode: 0o700 },
  )
  const repo = join(home, 'private-code')
  await mkdir(repo, { mode: 0o700 })
  await writeFile(
    join(state, 'sources.json'),
    JSON.stringify({ directories: [bin], repositories: [{ alias: 'demo', path: repo, directWrite: true }] }),
  )
  const reports: { isolated: boolean; aliases: string[]; checkout: boolean; leak: boolean }[] = []
  const workspace = randomUUID(),
    device = randomUUID(),
    code = `-${randomUUID()}`,
    agentId = randomUUID(),
    botId = randomUUID(),
    projectId = randomUUID(),
    bindingId = randomUUID()
  const token = randomUUID(),
    id = randomUUID(),
    chatId = randomUUID(),
    issueId = randomUUID()
  const now = new Date().toISOString(),
    later = new Date(Date.now() + 300000).toISOString()
  const run = { id, issueId, actorId: botId, status: 'running', revision: 1, leaseUntil: later }
  const issue = {
    id: issueId,
    key: 'TEST-1',
    title: 'work',
    projectId,
    description: 'approved',
    type: 'Task',
    status: 'Doing',
    priority: 'medium',
    assigneeId: botId,
    assignment: 'accepted',
    revision: 1,
    version: 1,
    parentId: null,
    labels: [],
    blockedBy: [],
    sprintId: null,
    rank: 1,
    createdAt: now,
    updatedAt: now,
    criteria: [],
    fields: {},
    ready: true,
  }
  const original = randomUUID()
  let credential = original,
    paired = false,
    deliver = false,
    revoked = false,
    leased = false,
    rotations = 0
  const results: string[] = [],
    approvals: boolean[] = [],
    actions: string[] = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const send = (value: unknown) => res.end(JSON.stringify(value))
    const refuse = () => {
      res.statusCode = 403
      send({ error: { code: 'DEVICE_DENIED' } })
    }
    if (req.headers['x-workspace-id'] !== workspace || req.method !== 'POST') return refuse()
    const path = req.url?.replace(`/api/v2/devices/${device}/`, '')
    if (path === 'pair' && !paired && body.pairCode === code) {
      paired = true
      return send({ credential, runnerId: device, validUntil: new Date(Date.now() + 2 * 86400000).toISOString() })
    }
    if (revoked || body.credential !== credential) return refuse()
    if (path === 'renew') {
      rotations++
      credential = body.nextCredential
      return res.destroy()
    }
    if (path === 'report') {
      if (body.profiles)
        reports.push({
          isolated: body.isolated,
          aliases: body.repositories,
          checkout: body.modes.includes('checkout'),
          leak: JSON.stringify(body).includes(home),
        })
      const assignment = {
        name: 'Local',
        botId,
        agentId,
        projectId,
        bindingId,
        profile: 'codex-default',
        fingerprint: body.profiles?.[0]?.fingerprint,
        model: 'local',
        engine: 'codex',
        mode: 'scratch',
      }
      const approved = body.approvedAgents?.includes(agentId) && body.approved?.includes(bindingId) && body.accepting
      approvals.push(!!approved)
      if (body.chatResult) results.push(body.chatResult.text ?? body.chatResult.error)
      if (approved && !deliver) {
        deliver = true
        return send({
          runnerId: device,
          assignments: [assignment],
          paused: false,
          scanRequested: false,
          homes: [{ agentId, botId, revision: 1, directives: [{ path: 'SOUL.md', version: 1, content: '# Test' }] }],
          chat: { ...assignment, id: chatId, prompt: 'chat-fixture', expiresAt: later, test: false },
        })
      }
      return send({
        runnerId: device,
        assignments: body.profiles?.length ? [assignment] : [],
        paused: false,
        scanRequested: false,
      })
    }
    if (path === 'lease' && body.bindingId === bindingId && !leased) {
      leased = true
      return send({
        job: {
          token,
          issue,
          memories: [],
          directives: [],
          run: {
            ...run,
            data: {
              agentId,
              runnerId: device,
              bindingId,
              engine: 'codex',
              mode: 'scratch',
              connectionAuth: 'apiKey',
              customEndpoint: false,
              model: 'local',
              scope: 'write',
              tools: [],
              timeoutMinutes: 5,
            },
          },
        },
      })
    }
    if (req.url?.startsWith(`/api/v2/runs/${id}/`) && req.headers.authorization === `Bearer ${token}`) {
      const action = req.url.split('/').pop()!
      actions.push(action === 'finish' ? `${action}-${body.status}-${body.summary}` : action)
      return send({ ...run, currentRevision: 1 })
    }
    return send({ job: null })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Missing loopback server')
    const url = `http://127.0.0.1:${address.port}`
    const args = ['connect', '--url', url, '--workspace', workspace, '--device', device, '--code', code]
    const pair = await cli(['connect', '--url', url], `koi-runner ${args.join(' ')}\n`)
    expect(pair.code, pair.out).toBe(0)
    expect(pair.out).not.toContain(code)
    expect(pair.out).toContain('Reported to koi: codex (ready)')
    expect(approvals).toEqual([false])
    const isolated = reports[0]!.isolated
    expect(reports[0]).toEqual({ aliases: ['demo'], isolated, checkout: isolated, leak: false })
    expect((await cli(args)).code).not.toBe(0)
    const file = join(state, 'session.json')
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect((await cli(['renew'])).code).not.toBe(0)
    expect((await readFile(file, 'utf8')).includes(credential)).toBe(true)
    expect((await cli(['renew'])).code).toBe(0)
    expect(rotations).toBe(1)
    expect((await readFile(file, 'utf8')).includes(original)).toBe(false)
    const session = cli(['run'])
    await vi.waitFor(() => expect(approvals.length).toBeGreaterThan(2), { timeout: 8000 })
    expect((await cli(['run'])).code).not.toBe(0)
    expect((await cli(['approve', '--agent', 'Local', '--project', projectId, '--trusted-host'])).code).toBe(0)
    await vi.waitFor(() => expect(results).toEqual([isolated ? 'reply' : 'denied']), { timeout: 10000 })
    await vi.waitFor(() => expect(actions).toContain('finish-succeeded-work'), { timeout: 5000 })
    expect(actions).toEqual(['heartbeat', 'checkpoint', 'heartbeat', 'submit', 'finish-succeeded-work'])
    expect((await cli(['deny', '--agent', '1'])).code).toBe(0)
    await vi.waitFor(() => expect(approvals.at(-1)).toBe(false), { timeout: 5000 })
    revoked = true
    const closed = await session
    expect(closed.code).not.toBe(0)
    for (const secret of [credential, token, account, code, original]) expect(closed.out.includes(secret)).toBe(false)
    expect(JSON.parse((await cli(['status'])).out)).toMatchObject({ paired: false, running: false, grants: 0 })
    expect(JSON.parse((await cli(['cleanup', '--apply'])).out)).toMatchObject([
      { id, empty: false, eligible: false, removed: false },
    ])
    const archive = join(home, 'handoff.tar')
    expect((await cli(['export', '--run', id, '--to', archive])).code).toBe(0)
    expect((await readFile(archive, 'utf8')).includes('saved')).toBe(true)
    expect((await stat(archive)).mode & 0o777).toBe(0o600)
  } finally {
    server.closeAllConnections()
    server.close()
  }
}, 35000)

it('AC-RUN-15 refuses a substituted directory, stops advertising a replaced source and honors foreground stop', async () => {
  const repo = join(home, 'approved'),
    other = join(home, 'other')
  for (const path of [repo, other]) await mkdir(path, { mode: 0o700 })
  const register = async (path: string) =>
    writeFile(
      join(state, 'sources.json'),
      JSON.stringify({ directories: [bin], repositories: [{ alias: 'demo', path }] }),
    )
  await register(repo)
  await writeFile(join(bin, 'codex'), '#!/bin/sh\n[ "$1" = --version ] && echo 1.2.3\n', { mode: 0o700 })
  const device = randomUUID(),
    agentId = randomUUID(),
    botId = randomUUID(),
    bindingId = randomUUID(),
    projectId = randomUUID()
  const approved: boolean[] = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    if (req.url?.endsWith('/lease')) return res.end(JSON.stringify({ job: null }))
    approved.push(body.approved?.includes(bindingId) ?? false)
    const assignment = {
      name: 'Local',
      botId,
      agentId,
      projectId,
      bindingId,
      profile: 'codex-default',
      fingerprint: body.profiles[0].fingerprint,
      model: 'local',
      engine: 'codex',
      mode: 'worktree',
      repository: 'demo',
    }
    res.end(JSON.stringify({ runnerId: device, assignments: [assignment], paused: false, scanRequested: false }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Missing loopback server')
    await writeFile(
      join(state, 'session.json'),
      JSON.stringify({
        baseUrl: `http://127.0.0.1:${address.port}`,
        deviceId: device,
        workspace: randomUUID(),
        credential: randomUUID(),
        validUntil: new Date(Date.now() + 2 * 86400000).toISOString(),
      }),
      { mode: 0o600 },
    )
    const session = cli(['run'])
    await vi.waitFor(() => expect(approved).toContain(false), { timeout: 5000 })
    const command = ['approve', '--agent', '1', '--trusted-host', '--path']
    expect((await cli([...command, other])).code).not.toBe(0)
    expect((await cli([...command, repo, '--direct-write'])).code).not.toBe(0)
    expect((await cli([...command, repo])).code).toBe(0)
    await vi.waitFor(() => expect(approved.at(-1)).toBe(true), { timeout: 6000 })
    await register(other)
    await vi.waitFor(() => expect(approved.at(-1)).toBe(false), { timeout: 6000 })
    expect((await cli(['stop'])).code).toBe(0)
    expect((await session).code).toBe(0)
    expect((await cli(['disconnect'])).code).toBe(0)
    expect((await stat(repo)).isDirectory()).toBe(true)
  } finally {
    server.closeAllConnections()
    server.close()
  }
}, 30000)

it('pins a locally supplied CA across reporting, a new process and renewal without changing host trust', async () => {
  const ca = join(home, 'ca.pem'),
    key = join(home, 'key.pem'),
    config = join(home, 'test.cnf')
  await writeFile(
    config,
    `[req]
distinguished_name = dn
x509_extensions = extensions
[dn]
[extensions]
basicConstraints = critical,CA:TRUE
subjectAltName = IP:127.0.0.1
`,
  )
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=test',
      '-config',
      config,
      '-keyout',
      key,
      '-out',
      ca,
    ],
    { stdio: 'pipe' },
  )
  const device = randomUUID(),
    workspace = randomUUID(),
    code = randomUUID()
  const requests: string[] = []
  const server = httpsServer({ key: await readFile(key), cert: await readFile(ca) }, (req, res) => {
    const op = req.url!.split('/').pop()!
    requests.push(op)
    req.resume()
    res.end(
      JSON.stringify({
        runnerId: device,
        credential: randomUUID(),
        validUntil: new Date(Date.now() + 172800000).toISOString(),
        assignments: [],
        paused: false,
        scanRequested: false,
      }),
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw Error('Missing TLS fixture')
    const url = `https://127.0.0.1:${addr.port}`
    const web = `koi-runner connect --url ${url} --workspace ${workspace} --device ${device} --code ${code}`
    const args = ['connect', '--url', url]
    expect((await cli(args, `${web}\n`)).code).not.toBe(0)
    expect((await cli(args, `${web} --ca-cert ${ca}\n`)).code).not.toBe(0)
    expect((await cli([...args, '--ca-cert', key], `${web}\n`)).code).not.toBe(0)
    expect(requests).toEqual([])
    const paired = await cli([...args, '--ca-cert', ca], `${web}\n`)
    expect(paired.code, paired.out).toBe(0)
    expect(paired.out).not.toContain(code)
    expect(paired.out).toContain('No supported CLI found')
    expect(paired.out).toContain('Runner is not running')
    expect(paired.out).toContain('koi-runner run')
    await rm(ca)
    expect((await cli(['renew'])).code).toBe(0)
    expect(JSON.parse((await cli(['status'])).out).customCA).toBe(true)
    expect(requests).toEqual(['pair', 'report', 'renew'])
    expect((await cli(['disconnect'])).code).toBe(0)
    expect(JSON.parse((await cli(['status'])).out).customCA).toBe(false)
  } finally {
    server.close()
  }
}, 15000)

it('AC-RUN-05/06 explains a local rejection without printing private values and clears the reason after repair', async () => {
  await writeFile(join(bin, 'codex'), '#!/bin/sh\n[ "$1" = --version ] && echo 0.173.0\n', { mode: 0o700 })
  const dir = join(home, '.codex')
  await mkdir(dir, { mode: 0o700 })
  const config = join(dir, 'config.toml')
  await writeFile(config, `model_provider = "${account}"`, { mode: 0o600 })
  const rejected = await cli(['scan'])
  expect(rejected.code).toBe(0)
  expect(rejected.out).not.toContain(account)
  expect(rejected.out).not.toContain(home)
  expect(JSON.parse(rejected.out).profiles[0]).toMatchObject({ status: 'unsupported', reason: 'CUSTOM_PROVIDER' })
  await writeFile(config, `[profiles.other]\nmodel_provider = "${account}"`)
  const repaired = JSON.parse((await cli(['scan'])).out).profiles[0]
  expect(repaired.status).toBe('ready')
  expect(repaired).not.toHaveProperty('reason')
})

it('AC-RUN-07 keeps provider commands out of discovery and requires informed approval before use', async () => {
  await writeFile(
    join(bin, 'codex'),
    `#!/bin/sh
[ "$1" = --version ] && [ ! -e "$HOME/.codex/config.toml" ] && echo 0.173.0\n`,
    { mode: 0o700 },
  )
  const dir = join(home, '.codex')
  await mkdir(dir, { mode: 0o700 })
  const config = join(dir, 'config.toml')
  const original = `model_provider="relay"
[model_providers.relay]
name="Private"
base_url="https://private.invalid/v1"
auth={command="/usr/bin/touch",args=["${home}/called"]}
http_headers={"X-Customer"="${account}"}`
  await writeFile(config, original, { mode: 0o600 })
  const scan = await cli(['scan'])
  const [p] = JSON.parse(scan.out).profiles
  expect(p.status).toBe('ready')
  const assignment = {
    name: 'Demo',
    agentId: randomUUID(),
    botId: randomUUID(),
    profile: p.key,
    fingerprint: p.fingerprint,
    engine: 'codex',
    model: 'local',
    mode: 'scratch',
    bindingId: null,
  }
  await writeFile(
    join(state, 'last.json'),
    JSON.stringify({ paused: false, isolated: true, assignments: [assignment], lastSeen: new Date().toISOString() }),
    { mode: 0o600 },
  )
  await writeFile(
    join(state, 'session.json'),
    JSON.stringify({
      baseUrl: 'https://koi.invalid',
      workspace: randomUUID(),
      deviceId: randomUUID(),
      credential: randomUUID(),
      validUntil: new Date(Date.now() + 60000).toISOString(),
    }),
    { mode: 0o600 },
  )
  const args = ['approve', '--agent', 'Demo']
  const denied = await cli(args)
  expect(denied.code).not.toBe(0)
  expect(denied.out).toContain('--allow-provider-command')
  const accepted = await cli([...args, '--allow-provider-command'])
  expect(accepted.code, accepted.out).toBe(0)
  const output =
    scan.out +
    denied.out +
    accepted.out +
    (await readFile(join(state, 'inventory.json'), 'utf8')) +
    (await readFile(join(state, 'grants.json'), 'utf8'))
  for (const secret of [home, account, 'private.invalid', '/usr/bin/touch']) expect(output).not.toContain(secret)
  await writeFile(config, original.replace('called', 'other'))
  expect((await cli([...args, '--allow-provider-command'])).code).not.toBe(0)
  await expect(stat(join(home, 'called'))).rejects.toMatchObject({ code: 'ENOENT' })
}, 15000)

it('AC-RUN-03/06/07 keeps reporting and receiving assignments while the service prompt is unanswered', async () => {
  await writeFile(join(bin, 'codex'), '#!/bin/sh\necho 0.173.0\n', { mode: 0o700 })
  const device = randomUUID(),
    agentId = randomUUID(),
    botId = randomUUID(),
    code = randomUUID()
  const reports: boolean[] = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    if (req.url?.endsWith('/pair'))
      return res.end(
        JSON.stringify({
          runnerId: device,
          credential: randomUUID(),
          validUntil: new Date(Date.now() + 172800000).toISOString(),
        }),
      )
    const p = body.profiles?.[0]
    const assignments =
      reports.length && p
        ? [
            {
              name: 'Demo',
              agentId,
              botId,
              profile: p.key,
              fingerprint: p.fingerprint,
              engine: 'codex',
              model: 'local',
              mode: 'scratch',
              bindingId: null,
            },
          ]
        : []
    reports.push(body.approvedAgents.includes(agentId))
    res.end(JSON.stringify({ runnerId: device, assignments, paused: false, scanRequested: false }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Missing fixture')
    // Use real readline with open pipes; opt into the interactive branch without installing a service.
    const tty = 'for(const s of [process.stdin,process.stdout]) Object.defineProperty(s,"isTTY",{value:true})'
    const child = spawn(
      process.execPath,
      [
        '--import',
        'data:text/javascript,' + encodeURIComponent(tty),
        join(home, 'cli.mjs'),
        'connect',
        '--url',
        `http://127.0.0.1:${address.port}`,
        '--workspace',
        randomUUID(),
        '--device',
        device,
        '--code',
        code,
      ],
      { cwd: home, env: { HOME: home, KOI_RUNNER_HOME: state, PATH: '/usr/bin:/bin', CODEX_API_KEY: account } },
    )
    children.add(child)
    const exited = once(child, 'close').then(([code]) => {
      children.delete(child)
      return code
    })
    let output = ''
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (chunk) => {
        output += chunk
      })
    await vi.waitFor(() => expect(output).toContain('per-user service?'), { timeout: 5000 })
    expect(JSON.parse((await cli(['status'])).out)).toMatchObject({ running: true, paired: true })
    const initial = JSON.parse((await cli(['agents'])).out)
    expect(initial).toMatchObject({ agents: [], approved: false, state: 'no_assignments' })
    await vi.waitFor(() => expect(reports.length).toBeGreaterThan(1), { timeout: 5000 })
    expect(JSON.parse((await cli(['agents'])).out)).toMatchObject({
      approved: false,
      agents: [{ agentId, approved: false }],
    })
    expect(reports.every((x) => !x)).toBe(true)
    child.stdin.write('n\n')
    await vi.waitFor(() => expect(output).toContain('Staying in the foreground'))
    expect((await cli(['approve', '--agent', '1', '--trusted-host'])).code).toBe(0)
    await vi.waitFor(() => expect(reports.at(-1)).toBe(true), { timeout: 5000 })
    expect(JSON.parse((await cli(['agents'])).out)).toMatchObject({
      approved: true,
      agents: [{ agentId, approved: true }],
    })
    expect((await cli(['stop'])).code).toBe(0)
    expect(await exited).toBe(0)
    expect(JSON.parse((await cli(['status'])).out)).toMatchObject({ running: false, service: false })
    for (const secret of [code, account]) expect(output).not.toContain(secret)
  } finally {
    server.closeAllConnections()
    server.close()
  }
}, 20000)

it('AC-RUN-04/06 reports a non-accepting heartbeat before slow discovery completes', async () => {
  const ready = join(home, 'probed')
  await writeFile(join(bin, 'codex'), `#!/bin/sh\nsleep 3\ntouch "${ready}"\necho 0.173.0\n`, { mode: 0o700 })
  const device = randomUUID(),
    reports: boolean[] = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    if (req.url?.endsWith('/report')) {
      const body = JSON.parse(Buffer.concat(chunks).toString())
      reports.push(
        await stat(ready).then(
          () => true,
          () => false,
        ),
      )
      if (body.accepting || body.approvedAgents.length || body.approved.length) res.statusCode = 400
    }
    res.end(
      JSON.stringify({
        runnerId: device,
        credential: randomUUID(),
        validUntil: new Date(Date.now() + 172800000).toISOString(),
        assignments: [],
        paused: false,
        scanRequested: false,
      }),
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Missing fixture')
    const connection = cli([
      'connect',
      '--url',
      `http://127.0.0.1:${address.port}`,
      '--workspace',
      randomUUID(),
      '--device',
      device,
      '--code',
      randomUUID(),
      '--foreground',
    ])
    await vi.waitFor(() => expect(reports).toContain(true), { timeout: 8000 })
    expect((await cli(['stop'])).code).toBe(0)
    const result = await connection
    expect(reports[0]).toBe(false)
    expect(result.out).toContain('Reported to koi: codex (ready)')
    expect(result.out).not.toContain('No supported CLI found')
  } finally {
    server.closeAllConnections()
    server.close()
  }
}, 15000)

it('AC-RUN-08 does not start a late test and retries only its timeout report after HTTP 503', async () => {
  await writeFile(
    join(bin, 'codex'),
    `#!/bin/sh
[ "$1" = --version ] && { echo 1.2.3;exit 0; }
cat >/dev/null;echo OK`,
    { mode: 0o700 },
  )
  const runnerId = randomUUID(),
    agentId = randomUUID(),
    botId = randomUUID(),
    id = randomUUID()
  const reports: unknown[] = []
  let dispatched = false
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const send = (value: unknown) => res.end(JSON.stringify(value))
    if (req.url?.endsWith('/pair'))
      return send({ runnerId, credential: randomUUID(), validUntil: new Date(Date.now() + 2 * 86400000).toISOString() })
    const task = {
      agentId,
      botId,
      model: 'local',
      profile: 'codex-default',
      fingerprint: body.profiles?.[0]?.fingerprint,
      engine: 'codex',
      mode: 'scratch',
      bindingId: null,
    }
    const now = Date.now()
    const reply = {
      runnerId,
      assignments: task.fingerprint ? [task] : [],
      paused: false,
      scanRequested: false,
      lastSeen: new Date(now).toISOString(),
    }
    if (body.chatResult) {
      reports.push(body.chatResult)
      if (reports.length === 1) {
        res.statusCode = 503
        return send({ error: { code: 'BUSY', message: account } })
      }
    }
    if (body.accepting && !dispatched) {
      dispatched = true
      return send({
        ...reply,
        chat: { ...task, id, prompt: 'test', test: true, expiresAt: new Date(now + 15000).toISOString() },
      })
    }
    return send(reply)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw Error('Missing port')
    const paired = await cli([
      'connect',
      '--url',
      `http://127.0.0.1:${addr.port}`,
      '--workspace',
      randomUUID(),
      '--device',
      runnerId,
      '--code',
      randomUUID(),
    ])
    expect(paired.code).toBe(0)
    expect((await cli(['approve', '--agent', '1', '--trusted-host'])).code).toBe(0)
    const running = cli(['run'])
    await vi.waitFor(() => expect(reports.length).toBe(2), { timeout: 10000 })
    await cli(['stop'])
    const { out } = await running
    expect(reports).toEqual([
      { id, error: 'timeout' },
      { id, error: 'timeout' },
    ])
    expect(out).toContain('HTTP_503')
    expect(out).not.toContain(account)
  } finally {
    server.closeAllConnections()
    server.close()
  }
}, 20000)
