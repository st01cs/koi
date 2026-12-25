import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'
import { runnerFiles } from '../../packages/operations/home.ts'
import type { Job } from './lease.ts'
import { privatePath } from './shared.ts'
import { git, worktree } from './workspace-git.ts'

export type LocalExecution = {
  root: string
  runId: string
  botId: string
  agentId: string
  profile: string
  fingerprint: string
  engine: string
  model: string
  mode: 'scratch' | 'worktree' | 'checkout'
  repository?: string
  directWrite?: boolean
  baseline?: string
  snapshot?: string[]
  test?: boolean
  chat?: string
  issue?: { key: string; title: string; description: string; criteria: unknown }
  rework?: Job['rework']
  memories?: { id: string; version: number; content: string }[]
  directives?: { path: string; version: number; content: string }[]
  isolation?: 'bubblewrap' | 'trusted-host'
}
const digest = (text: string) => createHash('sha256').update(text).digest('hex')
async function directory(path: string) {
  await mkdir(path, { mode: 0o700, recursive: true })
  await privatePath(path, true)
  return realpath(path)
}

// A device may have multiple daemon roots. A writer must exclude the others too.
export async function acquire(resource: string) {
  const root = await directory(`/tmp/koi-locks-${process.getuid?.()}`)
  const lock = join(root, digest(resource))
  const holder = `${process.pid}-${randomUUID()}`
  const pending = await mkdtemp(join(root, 'pending-'))
  try {
    await writeFile(join(pending, holder), '', { flag: 'wx', mode: 0o600 })
    const [existing] = await readdir(lock).catch((error) => {
      if (error.code !== 'ENOENT') throw error
      return []
    })
    if (existing) {
      const pid = Number(existing.split('-')[0])
      if (!Number.isSafeInteger(pid) || pid <= 0) throw Error('RESOURCE_BUSY')
      try {
        process.kill(pid, 0)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') await rm(join(lock, existing), { force: true })
      }
    }
    // rename replaces an empty stale lock, but never another owner's non-empty directory.
    await rename(pending, lock)
  } catch {
    await rm(pending, { recursive: true, force: true })
    throw Error('RESOURCE_BUSY')
  }
  return async () => {
    await rm(join(lock, holder))
    await rmdir(lock).catch((error) => {
      if (error.code !== 'ENOTEMPTY' && error.code !== 'ENOENT') throw error
    })
  }
}

const entry = z.object({ version: z.int().positive(), hash: z.string() })
export async function syncHome(
  root: string,
  input: Pick<LocalExecution, 'botId' | 'agentId' | 'engine' | 'directives'>,
) {
  z.uuid().parse(input.botId)
  z.uuid().parse(input.agentId)
  const homes = await directory(join(root, 'bots'))
  const bot = await directory(join(homes, input.botId))
  const home = await directory(join(bot, input.agentId))
  const release = await acquire(home)
  try {
    const files = (input.directives ?? []).filter((file) => file.path !== 'CLAUDE.md' || input.engine === 'claude')
    const path = join(home, '.versions')
    const entries = await readdir(home)
    const previous: Record<string, z.infer<typeof entry>> = {}
    if (entries.includes('.versions')) {
      await privatePath(path)
      Object.assign(
        previous,
        z.partialRecord(z.enum(runnerFiles), entry).parse(JSON.parse(await readFile(path, 'utf8'))),
      )
    }
    for (const [name, info] of Object.entries(previous)) {
      const file = join(home, name)
      if (!entries.includes(name)) throw Error('HOME_CONFLICT')
      await privatePath(file)
      if (digest(await readFile(file, 'utf8')) !== info.hash) throw Error('HOME_CONFLICT')
    }
    const next: typeof previous = {}
    for (const file of files) {
      const name = z.enum(runnerFiles).parse(file.path)
      const last = previous[name],
        hash = digest(file.content)
      if (
        next[name] ||
        (!last && entries.includes(name)) ||
        (last && (last.version > file.version || (last.version === file.version && last.hash !== hash)))
      )
        throw Error('HOME_CONFLICT')
      next[name] = { version: file.version, hash }
    }
    const update = async (name: string, content: string) => {
      const tmp = join(home, randomUUID())
      await writeFile(tmp, content, { mode: 0o600, flag: 'wx' })
      await rename(tmp, join(home, name))
    }
    for (const file of files)
      if (next[file.path]!.hash !== previous[file.path]?.hash) await update(file.path, file.content)
    for (const name of Object.keys(previous)) if (!next[name]) await rm(join(home, name))
    if (JSON.stringify(previous) !== JSON.stringify(next)) await update('.versions', JSON.stringify(next))
    return files
  } finally {
    await release()
  }
}

async function checkLinks(path: string, root = true) {
  for (const name of await readdir(path)) {
    const file = join(path, name)
    const st = await lstat(file)
    if (name === '.git' && root && st.isDirectory()) continue
    if (st.isDirectory()) await checkLinks(file, false)
    else if (!st.isFile() || st.nlink !== 1) throw Error('UNSAFE_CHECKOUT')
  }
}
async function checkout(source: string) {
  const entries = await readdir(source)
  if (!entries.length) return { base: null, changes: () => readdir(source) }
  if (!entries.includes('.git') || !(await lstat(join(source, '.git'))).isDirectory()) throw Error('UNSAFE_CHECKOUT')
  const keys = await git(source, 'config', '--local', '--no-includes', '--name-only', '--list')
  if (/^(?:filter\.|include(?:if)?\.|core\.worktree|extensions\.worktreeconfig|core\.sparsecheckout)/im.test(keys))
    throw Error('UNSAFE_CHECKOUT')
  const changes = () =>
    git(source, 'status', '--porcelain=v1', '--ignored', '--untracked-files=all', '--ignore-submodules=none')
  if (await changes()) throw Error('DIRTY_CHECKOUT')
  await checkLinks(source)
  return { base: await git(source, 'rev-parse', '--verify', 'HEAD^{commit}'), changes }
}

async function checkSource(root: string, source: string) {
  // Resolve existing ancestors before creating anything under a misconfigured source.
  let parent = resolve(root)
  while (
    !(await lstat(parent).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    }))
  )
    parent = dirname(parent)
  const destination = join(await realpath(parent), resolve(root).slice(parent.length))
  if (
    source === '/' ||
    source === destination ||
    destination.startsWith(`${source}/`) ||
    source.startsWith(`${destination}/`)
  )
    throw Error('INVALID_SOURCE')
}

export async function prepareWorkspace(input: LocalExecution) {
  const { runId, mode, repository, chat } = input
  for (const id of [input.botId, input.agentId, runId]) z.uuid().parse(id)
  if (
    !['scratch', 'worktree', 'checkout'].includes(mode) ||
    !isAbsolute(input.root) ||
    (chat !== undefined && mode !== 'scratch') ||
    (mode === 'scratch' ? repository !== undefined : !repository || !isAbsolute(repository)) ||
    (mode !== 'worktree' && (input.baseline || input.snapshot?.length))
  )
    throw Error('INVALID_WORKSPACE')
  if (mode === 'checkout' && (!input.directWrite || input.isolation === 'trusted-host'))
    throw Error('DIRECT_WRITE_DENIED')
  const source = repository && (await realpath(repository))
  if (source) {
    if (!(await lstat(resolve(repository!))).isDirectory() || source !== resolve(repository!))
      throw Error('INVALID_SOURCE')
    await checkSource(input.root, source)
  }
  const root = await directory(input.root),
    runs = await directory(join(root, 'runs'))
  const files = chat === undefined || input.directives ? await syncHome(root, input) : []
  let release: (() => Promise<void>) | undefined
  try {
    let direct: Awaited<ReturnType<typeof checkout>> | undefined
    if (mode === 'checkout') {
      release = await acquire(source!)
      direct = await checkout(source!)
    }
    const tree = mode === 'worktree' ? await worktree(source!, runs, runId, input.baseline, input.snapshot) : undefined
    const dir = tree?.directory ?? (await mkdtemp(join(runs, `${runId}-`)))
    const cwd = tree?.cwd ?? (direct ? source! : await directory(join(dir, 'work')))
    const home = await directory(join(dir, 'home')),
      tmp = await directory(join(dir, 'tmp'))
    let closed = false
    return {
      directory: dir,
      cwd,
      home,
      tmp,
      directives: files,
      base: tree?.base ?? direct?.base,
      async close() {
        if (closed) return
        closed = true
        try {
          if (chat !== undefined) await rm(dir, { recursive: true, force: true })
          else {
            for (const path of [home, tmp]) await rm(path, { recursive: true, force: true })
            if (direct)
              await writeFile(
                join(dir, 'changes.json'),
                JSON.stringify({ base: direct.base, changes: await direct.changes() }),
                { mode: 0o600, flag: 'wx' },
              )
          }
        } finally {
          await release?.()
        }
      },
    }
  } catch (error) {
    await release?.()
    throw error
  }
}
