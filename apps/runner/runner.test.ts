import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { Issue } from '../../packages/sdk/index.ts'
import { bindingSchema, command, runAdapter, worktree } from './adapters.ts'

// Only the synthetic Node child runs. Never look up or invoke installed model CLIs.
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>()
  return {
    ...real,
    spawn: (program: string, args: string[], options: import('node:child_process').SpawnOptions) => {
      const task = `let text='';process.stdin.on('data',s=>text+=s);process.stdin.on('end',()=>{
    const task=JSON.parse(text.split('Task: ').at(-1));
    if(task.title==='hold')return setInterval(()=>{},1000);
    if(task.title==='secret')return console.log(JSON.stringify({summary:process.env.OPENAI_API_KEY||process.env.ANTHROPIC_API_KEY}));
    console.log(JSON.stringify({summary:process.argv.slice(1).join(' ')}));
  })`
      return real.spawn(process.execPath, ['-e', task, program, ...args], options)
    },
  }
})
const issue = (title: string) => ({ title, description: 'untrusted', key: 'AUT-1', criteria: [] }) as unknown as Issue
it.each(['codex', 'claude'] as const)(
  'runs %s with private worktree, isolated credentials, redaction and cancellation',
  async (adapter) => {
    const root = await mkdtemp(join(tmpdir(), 'runner-test-'))
    try {
      const b = bindingSchema.parse({
        bindingId: randomUUID(),
        token: randomUUID(),
        repository: process.cwd(),
        adapter,
        modelKey: randomUUID(),
        isolation: 'trusted-host',
      })
      const [a, other] = await Promise.all([
        worktree(b.repository, root, randomUUID()),
        worktree(b.repository, root, randomUUID()),
      ])
      await writeFile(join(a.cwd, 'example.txt'), 'retained')
      await expect(readFile(join(other.cwd, 'example.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
      const invoke = command(b, a)
      expect(Object.values(invoke.env)).not.toContain(b.token)
      expect(invoke.env[adapter === 'codex' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY']).toBeUndefined()
      expect(command({ ...b, isolation: 'bubblewrap' }, a).binary).toBe('bwrap')
      const result = await runAdapter(b, a, issue('safe'), AbortSignal.timeout(5000))
      expect(result).toContain(
        adapter === 'codex' ? 'codex exec --sandbox workspace-write' : 'claude --print --output-format text',
      )
      await expect(runAdapter(b, other, issue('secret'), AbortSignal.timeout(5000))).rejects.toThrow('UNSAFE_RESULT')
      const blocked = await worktree(b.repository, root, randomUUID())
      await expect(runAdapter(b, blocked, issue('hold'), AbortSignal.timeout(200))).rejects.toThrow('ADAPTER_FAILED')
      expect(await readFile(join(a.cwd, 'example.txt'), 'utf8')).toBe('retained')
    } finally {
      await rm(root, { force: true, recursive: true })
    }
  },
)
