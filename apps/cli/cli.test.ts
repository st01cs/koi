import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import Fastify from 'fastify'
import { afterAll, beforeAll, expect, test } from 'vitest'

const api = Fastify()
const home = mkdtempSync(join(tmpdir(), 'cli-test-'))
const entry = fileURLToPath(new URL('./index.ts', import.meta.url))
let url: string
api.get('/api/v1/me', async (req, reply) => {
  if (req.headers.authorization !== 'Bearer synthetic')
    return reply.code(401).send({ error: { code: 'INVALID_CREDENTIAL', message: 'Rejected' } })
  return { actor: { id: 'me' }, workspace: { id: 'ws' } }
})
api.get('/api/v1/issues', async (req) => ({
  items: [{ id: 'one', ...(req.query as object) }, { id: 'two' }],
  total: 2,
}))
api.get<{ Params: { ref: string } }>('/api/v1/issues/:ref', async (req) => ({ id: req.params.ref }))
api.post<{ Params: { ref: string } }>('/api/v1/issues/:ref/start', async (req) => ({
  id: 'run-' + req.params.ref,
  issueId: req.params.ref,
}))
api.post<{ Params: { id: string } }>('/api/v1/runs/:id/checkpoint', async (req) => ({
  runId: req.params.id,
  summary: (req.body as { summary: string }).summary,
}))
api.patch('/api/v1/issues/:ref', async (req, reply) => {
  if ((req.body as { version: number }).version !== 2)
    return reply.code(409).send({ error: { code: 'VERSION_CONFLICT', message: 'Refresh', details: { version: 2 } } })
  return { key: req.headers['idempotency-key'], ...(req.body as object) }
})
api.post('/api/v1/imports', async (req) => req.body)
api.post('/api/v1/imports/:id/confirm', async () => ({ status: 'running' }))
beforeAll(async () => {
  url = await api.listen({ host: '127.0.0.1', port: 0 })
})
afterAll(async () => {
  await api.close()
})
function run(args: string[], env: NodeJS.ProcessEnv = {}, input = '', cwd = home) {
  return new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), entry, ...args], {
      cwd,
      env: { CLI_HOME: home, API_URL: url, API_TOKEN: 'synthetic', WORKSPACE_ID: 'ws', ...env },
    })
    let stdout = '',
      stderr = ''
    child.stdout.on('data', (data) => (stdout += data))
    child.stderr.on('data', (data) => (stderr += data))
    child.on('error', reject)
    child.on('close', (code) => resolve({ stdout, stderr, code }))
    child.stdin.end(input)
  })
}
test('CLI filters JSONL results, sends typed edits, and returns recoverable diagnostics separately', async () => {
  expect(await run(['issue', 'list', '--jsonl', '--fields', 'id,q', '--q', 'A&B'])).toEqual({
    stdout: '{"id":"one","q":"A&B"}\n{"id":"two"}\n',
    stderr: '',
    code: 0,
  })
  const stale = await run(['issue', 'update', 'I-1', '--version', '1', '--json'])
  expect(stale).toMatchObject({ code: 4, stdout: '' })
  expect(JSON.parse(stale.stderr)).toMatchObject({
    error: { code: 'VERSION_CONFLICT', recovery: 'refresh', details: { version: 2 } },
  })
  const ok = await run([
    'issue',
    'update',
    'I-1',
    '--version',
    '2',
    '--labels',
    'a,b',
    '--idempotency-key',
    'edit',
    '--json',
  ])
  expect(JSON.parse(ok.stdout)).toEqual({ version: 2, labels: ['a', 'b'], key: 'edit' })
  const invalid = await run(['issue', 'get', '../me', '--json'])
  expect(invalid).toMatchObject({ code: 2, stdout: '' })
  expect(JSON.parse(invalid.stderr)).toMatchObject({ error: { code: 'INVALID_INPUT' } })
  expect((await run(['issue', 'list', '--lang', 'zh'])).stdout).toContain('搜索工作项')
})
test('login protects credentials and trusts only a reviewed project config at this origin', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'profile-'))
  const options = { API_TOKEN: undefined, CLI_PROFILE: 'private' }
  const login = await run(['login', '--stdin', '--json'], options, 'synthetic\n', cwd)
  expect(login.code).toBe(0)
  expect(login.stdout).not.toContain('synthetic')
  expect(statSync(join(home, 'profiles', 'private.json')).mode & 0o777).toBe(0o600)
  writeFileSync(join(cwd, '.work.json'), JSON.stringify({ baseUrl: 'https://example.invalid' }))
  expect((await run(['whoami', '--json'], { ...options, API_URL: undefined }, '', cwd)).code).toBe(0)
  const show = async () =>
    JSON.parse((await run(['config', 'show', '--json'], { ...options, API_URL: undefined }, '', cwd)).stdout)
  expect(await show()).toMatchObject({ baseUrl: url, trusted: false, authenticated: true })
  await run(['config', 'trust', '--json'], options, '', cwd)
  expect(await show()).toMatchObject({ baseUrl: 'https://example.invalid', trusted: true, authenticated: false })
  writeFileSync(join(cwd, '.work.json'), JSON.stringify({ baseUrl: 'https://changed.invalid' }))
  expect(await show()).toMatchObject({ baseUrl: url, trusted: false })
  await run(['logout'], options, '', cwd)
  expect(await show()).toMatchObject({ authenticated: false })
})
test('named sessions do not switch each other or another worktree', async () => {
  const a = { WORK_SESSION: 'a' },
    b = { WORK_SESSION: 'b' }
  await Promise.all([run(['work', 'start', 'A'], a), run(['work', 'start', 'B'], b)])
  const checkpoint = ['work', 'checkpoint', '--summary', 'ready', '--json']
  expect(JSON.parse((await run(checkpoint, a)).stdout)).toEqual({ runId: 'run-A', summary: 'ready' })
  expect((await run(checkpoint, a, '', mkdtempSync(join(tmpdir(), 'tree-')))).code).toBe(2)
  await run(['session', 'clear'], a)
  expect((await run(checkpoint, a)).code).toBe(2)
  expect(JSON.parse((await run(checkpoint, b)).stdout).runId).toBe('run-B')
})
test('CSV import previews a local file and needs explicit confirmation', async () => {
  const csv = 'Key,Summary\nA-1,Example\n'
  writeFileSync(join(home, 'input.csv'), csv)
  const preview = await run([
    'import',
    'preview',
    '--project',
    'p',
    '--source',
    'dc',
    '--file',
    'input.csv',
    '--json',
    '--non-interactive',
  ])
  expect(JSON.parse(preview.stdout)).toEqual({ projectId: 'p', source: 'dc', csv, mode: 'csv' })
  expect(JSON.parse((await run(['import', 'confirm', 'job', '--json'])).stdout)).toEqual({ status: 'running' })
})
