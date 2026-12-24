import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Issue } from '../../packages/sdk/index.ts'
import { bindingSchema, command, runAdapter, worktree } from './adapters.ts'

// Only the synthetic Node child runs. Never look up or invoke installed model CLIs.
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>()
  return {
    ...real,
    spawn: (program: string, args: string[], options: import('node:child_process').SpawnOptions) => {
      const task = `
        const text = require('node:fs').readFileSync(0, 'utf8')
        const task = JSON.parse(text.split('Task: ').at(-1))
        const { CODEX_HOME, CODEX_API_KEY, ANTHROPIC_API_KEY } = process.env
        const auth = Object.keys(process.env).filter(k => k === 'CODEX_HOME' || k.endsWith('_API_KEY'))
        let summary = process.argv.slice(1).join(' ')
        if (task.title === 'local') {
          if (CODEX_HOME !== task.description) throw Error('unexpected home')
          summary = require('node:fs').readFileSync(CODEX_HOME + '/config.toml', 'utf8')
        }
        if (task.title === 'hold') setInterval(() => {}, 1000)
        else if (task.title === 'secret') {
          console.log(JSON.stringify({summary: CODEX_API_KEY || ANTHROPIC_API_KEY || task.description}))
        } else console.log(JSON.stringify({summary: auth.join(',') + ' ' + summary}))
      `
      return real.spawn(process.execPath, ['-e', task, program, ...args], options)
    },
  }
})
const issue = (title: string, description = 'untrusted') =>
  ({ title, description, key: 'AUT-1', criteria: [] }) as unknown as Issue
const base = { bindingId: randomUUID(), token: randomUUID(), repository: process.cwd(), adapter: 'codex' }
const local = { ...base, authMode: 'local', isolation: 'trusted-host', codexHome: '/synthetic/codex' }

beforeEach(() => {
  for (const key of ['CODEX_HOME', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'ANTHROPIC_API_KEY']) vi.stubEnv(key, 'inherited')
})
afterEach(() => vi.unstubAllEnvs())

it('requires a key unless a single trusted-host Codex slot explicitly selects a local home', () => {
  expect(bindingSchema.parse(local).slots).toBe(1)
  const api = { ...base, authMode: 'api-key', modelKey: randomUUID() }
  expect(bindingSchema.parse(api).isolation).toBe('bubblewrap')
  for (const invalid of [
    base,
    { ...base, modelKey: '   ' },
    { ...api, modelKey: undefined },
    { ...api, codexHome: local.codexHome },
    { ...local, authMode: undefined },
    { ...local, modelKey: api.modelKey },
    { ...local, adapter: 'claude' },
    { ...local, isolation: undefined },
    { ...local, isolation: 'bubblewrap' },
    { ...local, codexHome: undefined },
    { ...local, codexHome: './relative' },
    { ...local, slots: 2 },
  ]) {
    expect(bindingSchema.safeParse(invalid).success).toBe(false)
  }
})

it('reads only the selected Codex home with private HOME and TMPDIR and no model keys', async () => {
  const root = await mkdtemp(join(tmpdir(), 'runner-test-'))
  try {
    const codexHome = await mkdtemp(join(root, 'codex-'))
    await writeFile(join(codexHome, 'config.toml'), 'profile = "synthetic"')
    const b = bindingSchema.parse({ ...local, codexHome })
    const tree = await worktree(b.repository, root, randomUUID())
    const { env, binary } = command(b, tree)
    expect(binary).toBe('codex')
    expect(env.HOME).toBe(join(tree.directory, 'home'))
    expect(env.TMPDIR).toBe(join(tree.directory, 'tmp'))
    expect(Object.values(env)).not.toContain(b.token)
    await expect(runAdapter(b, tree, issue('local', codexHome), AbortSignal.timeout(5000))).resolves.toBe(
      'CODEX_HOME profile = "synthetic"',
    )
    const other = await worktree(b.repository, root, randomUUID())
    await expect(runAdapter(b, other, issue('secret', b.token), AbortSignal.timeout(5000))).rejects.toThrow(
      'UNSAFE_RESULT',
    )
  } finally {
    await rm(root, { force: true, recursive: true })
  }
})

it.each(['codex', 'claude'] as const)(
  'runs %s with private worktree, isolated credentials, redaction and cancellation',
  async (adapter) => {
    const root = await mkdtemp(join(tmpdir(), 'runner-test-'))
    try {
      const modelKey = randomUUID()
      const b = bindingSchema.parse({ ...base, adapter, modelKey, isolation: 'trusted-host' })
      const [a, other] = await Promise.all([
        worktree(b.repository, root, randomUUID()),
        worktree(b.repository, root, randomUUID()),
      ])
      await writeFile(join(a.cwd, 'example.txt'), 'retained')
      await expect(readFile(join(other.cwd, 'example.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
      const invoke = command(b, a)
      expect(Object.values(invoke.env)).not.toContain(b.token)
      const key = adapter === 'codex' ? 'CODEX_API_KEY' : 'ANTHROPIC_API_KEY'
      expect(invoke.env[key]).toBe(modelKey)
      expect(command(bindingSchema.parse({ ...base, adapter, modelKey, authMode: 'api-key' }), a).binary).toBe('bwrap')
      const result = await runAdapter(b, a, issue('safe'), AbortSignal.timeout(5000))
      const prefix =
        adapter === 'codex' ? 'codex exec --sandbox workspace-write' : 'claude --print --output-format text'
      expect(result.startsWith(`${key} ${prefix}`)).toBe(true)
      await expect(runAdapter(b, other, issue('secret'), AbortSignal.timeout(5000))).rejects.toThrow('UNSAFE_RESULT')
      const blocked = await worktree(b.repository, root, randomUUID())
      await expect(runAdapter(b, blocked, issue('hold'), AbortSignal.timeout(200))).rejects.toThrow('ADAPTER_FAILED')
      expect(await readFile(join(a.cwd, 'example.txt'), 'utf8')).toBe('retained')
    } finally {
      await rm(root, { force: true, recursive: true })
    }
  },
)
