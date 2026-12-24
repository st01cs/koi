import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { type LocalExecution, prepareWorkspace } from './workspace.ts'
import { git } from './workspace-git.ts'

let dir: string, input: LocalExecution
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'koi-workspace-')))
  input = {
    root: join(dir, 'state'),
    runId: randomUUID(),
    agentId: randomUUID(),
    botId: randomUUID(),
    mode: 'scratch',
    profile: 'codex-default',
    fingerprint: 'test',
    engine: 'codex',
    model: 'local',
  }
})
afterEach(() => rm(dir, { recursive: true, force: true }))
async function repo() {
  const path = join(dir, 'repo')
  await mkdir(path)
  await git(path, 'init', '--initial-branch=main')
  await writeFile(join(path, 'AGENTS.md'), 'approved')
  await git(path, 'add', 'AGENTS.md')
  await git(path, '-c', 'user.email=test@example.invalid', '-c', 'user.name=Synthetic', 'commit', '-m', 'base')
  return path
}

it('AC-RUN-13 updates authorized versions only, rejects local conflicts and isolates peer agents', async () => {
  const file = { path: 'SOUL.md', content: 'initial', version: 1 }
  const config = { ...input, directives: [file, { ...file, path: 'CLAUDE.md' }] }
  const home = join(input.root, 'bots', input.botId, input.agentId)
  const first = await prepareWorkspace(config)
  expect(first.directives).toEqual([file])
  expect(await readdir(first.cwd)).toEqual([])
  await first.close()
  file.version++
  file.content = 'new'
  await (await prepareWorkspace(config)).close()
  expect(await readFile(join(home, 'SOUL.md'), 'utf8')).toBe('new')
  await writeFile(join(home, 'SOUL.md'), 'local')
  await expect(prepareWorkspace(config)).rejects.toThrow('HOME_CONFLICT')
  await (await prepareWorkspace({ ...config, agentId: randomUUID() })).close()
  expect(await readFile(join(home, 'SOUL.md'), 'utf8')).toBe('local')
})

it('AC-RUN-14 chat uses an empty disposable workspace, never an approved repository', async () => {
  const chat = { ...input, chat: 'hello' }
  const tree = await prepareWorkspace(chat)
  expect(await readdir(tree.cwd)).toEqual([])
  await tree.close()
  await expect(readdir(tree.directory)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(prepareWorkspace({ ...chat, mode: 'worktree', repository: dir })).rejects.toThrow('INVALID_WORKSPACE')
})

it('AC-RUN-15 clones commits only, overlays approved files, rejects traversal and preserves work products', {
  timeout: 20000,
}, async () => {
  const repository = await repo()
  const config = { ...input, repository, mode: 'worktree' as const }
  await writeFile(join(repository, 'AGENTS.md'), 'local')
  await writeFile(join(repository, 'private'), 'private')
  const tree = await prepareWorkspace(config)
  expect(await readFile(join(tree.cwd, 'AGENTS.md'), 'utf8')).toBe('approved')
  expect(await git(tree.cwd, 'remote')).toBe('')
  const chosen = await prepareWorkspace({ ...config, baseline: 'main', snapshot: ['AGENTS.md'] })
  expect(await readFile(join(chosen.cwd, 'AGENTS.md'), 'utf8')).toBe('local')
  expect(await readdir(chosen.cwd)).not.toContain('private')
  await writeFile(join(chosen.cwd, 'AGENTS.md'), 'result')
  await chosen.close()
  await tree.close()
  expect(await readFile(join(chosen.cwd, 'AGENTS.md'), 'utf8')).toBe('result')
  expect(await readFile(join(repository, 'AGENTS.md'), 'utf8')).toBe('local')
  await symlink(join(repository, 'private'), join(repository, 'link'))
  for (const path of ['link', '../escape', '.git/config'])
    await expect(prepareWorkspace({ ...config, snapshot: [path] })).rejects.toThrow('INVALID_SNAPSHOT')
})

it('AC-RUN-15 direct writes require a clean authorized source, an exclusive lock and a sandbox', async () => {
  const repository = await repo()
  const config = { ...input, repository, mode: 'checkout' as const }
  await expect(prepareWorkspace(config)).rejects.toThrow('DIRECT_WRITE_DENIED')
  const approved = { ...config, directWrite: true }
  await expect(prepareWorkspace({ ...approved, isolation: 'trusted-host' })).rejects.toThrow('DIRECT_WRITE_DENIED')
  const first = await prepareWorkspace(approved)
  try {
    await expect(prepareWorkspace({ ...approved, root: join(dir, 'second') })).rejects.toThrow('RESOURCE_BUSY')
    await writeFile(join(first.cwd, 'AGENTS.md'), 'written')
  } finally {
    await first.close()
  }
  expect(await readFile(join(first.directory, 'changes.json'), 'utf8')).toContain('AGENTS.md')
  await expect(prepareWorkspace(approved)).rejects.toThrow('DIRTY_CHECKOUT')
  expect(await readFile(join(repository, 'AGENTS.md'), 'utf8')).toBe('written')
})

it('AC-RUN-15 rejects state nested within a source before creating any files', async () => {
  const repository = await repo()
  await expect(
    prepareWorkspace({ ...input, repository, root: join(repository, 'state'), mode: 'worktree' }),
  ).rejects.toThrow('INVALID_SOURCE')
  expect(await readdir(repository)).not.toContain('state')
})

it('AC-RUN-15 only scans explicitly selected children; managed clone is a clean disconnected snapshot', async () => {
  const { repository } = await import('./repository.ts')
  const { Local, directory } = await import('./local.ts')
  const local = new Local(await directory(join(dir, 'private', 'state')))
  const source = await repo(),
    storage = join(dir, 'storage')
  await mkdir(storage)
  await writeFile(join(source, 'AGENTS.md'), 'do not copy')
  const dev = join(dir, 'development')
  await mkdir(dev)
  await symlink(source, join(dev, 'ignored'))
  await mkdir(join(dev, 'allowed', '.git'), { recursive: true })
  expect(await repository(local, ['scan', '--path', dev])).toEqual({ candidates: ['allowed'] })
  expect(await local.repositories()).toEqual([])
  const clone = ['clone', '--alias', 'demo', '--path', storage, '--from']
  for (const from of ['git@host.invalid:repo', 'http://host.invalid/repo', 'https://user:pw@host.invalid/repo'])
    await expect(repository(local, [...clone, from])).rejects.toThrow()
  await expect(repository(local, [...clone, source, '--direct-write'])).rejects.toThrow()
  expect(await repository(local, [...clone, source])).toMatchObject({
    alias: 'demo',
    directWrite: false,
    approved: false,
  })
  const [registered] = await local.repositories()
  expect(await git(registered!.path, 'remote')).toBe('')
  const workspace = await prepareWorkspace({ ...input, mode: 'worktree', repository: registered!.path })
  expect(await readFile(join(workspace.cwd, 'AGENTS.md'), 'utf8')).toBe('approved')
  await workspace.close()
  expect(await readFile(join(source, 'AGENTS.md'), 'utf8')).toBe('do not copy')
  await expect(repository(local, [...clone, source])).rejects.toThrow('Duplicate')
})
