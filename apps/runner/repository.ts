import { lstat, mkdir, mkdtemp, readdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { repositoryAlias } from '../../packages/operations/onboarding.ts'
import { exclusive, type Local, LocalError, read, save, sources } from './local.ts'
import { git, cloneSource } from './workspace-git.ts'

async function folder(local: Local, value?: string) {
  if (!value || !isAbsolute(value)) throw new LocalError('Select an absolute directory.')
  const path = await realpath(value)
  if (
    path !== resolve(value) ||
    path === '/' ||
    path === (await realpath(homedir())) ||
    path === local.home ||
    path.startsWith(local.home + '/') ||
    local.home.startsWith(path + '/') ||
    !(await lstat(path)).isDirectory()
  )
    throw new LocalError('Select a dedicated directory outside Runner state.')
  return path
}

// Explicit local-only command. No remote request can name a directory, URL or Git credential.
export async function repository(local: Local, [action, ...args]: string[]) {
  const string = { type: 'string' } as const
  const { values: v } = parseArgs({
    args,
    options: { alias: string, path: string, from: string, 'direct-write': { type: 'boolean' } },
  })
  if (action === 'scan') {
    const root = await folder(local, v.path)
    const names = []
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const marker = await lstat(join(root, entry.name, '.git')).catch(() => undefined)
      if (marker?.isDirectory() || marker?.isFile()) names.push(entry.name)
    }
    return { candidates: names.sort() }
  }
  if (action !== 'add' && action !== 'clone') throw new LocalError('Use repository scan, add or clone.')
  const alias = repositoryAlias.parse(v.alias)
  return exclusive(local.file('sources.pid'), async () => {
    const file = local.file('sources.json')
    const config = (await read(file, sources)) ?? {}
    const entries = config.repositories ?? []
    if (entries.some((r) => r.alias === alias) || entries.length >= 100)
      throw new LocalError('Duplicate alias or full registry.')
    const directWrite = !!v['direct-write']
    let path: string
    if (action === 'clone') {
      if (!v.from || directWrite) throw new LocalError('Provide an explicit source. Managed clones are read only.')
      const from = isAbsolute(v.from) ? await folder(local, v.from) : v.from
      const parent = await folder(local, v.path)
      if (isAbsolute(from) && (parent === from || parent.startsWith(from + '/')))
        throw new LocalError('Select storage outside the source.')
      if (!isAbsolute(from)) {
        const u = new URL(from)
        if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || !from.startsWith('https://'))
          throw new LocalError('Use a public HTTPS URL without credentials or a local Git source.')
      }
      const dir = await mkdtemp(join(parent, `koi-${alias}-`))
      path = join(dir, 'source.git')
      await mkdir(path, { mode: 0o700 })
      await cloneSource(dir, from, path)
      await git(path, 'remote', 'remove', 'origin')
      await git(path, 'rev-parse', '--verify', 'HEAD^{commit}')
    } else {
      if (v.from) throw new LocalError('Use clone for a Git source.')
      path = await folder(local, v.path)
    }
    await save(file, sources.parse({ ...config, repositories: [...entries, { alias, path, directWrite }] }))
    return { alias, path, directWrite, approved: false }
  })
}
