import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import { homeAccess, type Home, type HomeChange, type HomeResult } from '../../packages/operations/home.ts'
import { ClientError, type Client, type Me } from '../../packages/sdk/index.ts'
import { invalid, parse } from './config.ts'

const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const entry = z.object({
  path: z.string().max(240),
  version: z.int().positive(),
  digest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable(),
})
const manifest = z.object({ target: z.string(), items: z.array(entry) })
function privateFile(path: string, dir = false) {
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) return false
  if (
    (dir ? !info.isDirectory() : !info.isFile() || info.nlink !== 1 || info.size > 4194304) ||
    info.uid !== process.getuid?.() ||
    info.mode & 0o077
  )
    invalid('Expected private files and folders, no links / 仅支持私有目录和普通文件')
  return true
}
function save(path: string, text: string) {
  const tmp = join(dirname(path), '.koi-' + randomUUID())
  writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 })
  renameSync(tmp, path)
}
// Pull never overwrites a local edit. New files and deletes require explicit API changes.
export async function syncHome(client: Client, action: string, directory: string, input: Record<string, unknown>) {
  const id = z.uuid().parse(input.botId)
  const me = await client.get<Me>('/me')
  if (!me.workspace?.botModel) invalid('Bot workspace required')
  const target = hash(JSON.stringify([client.baseUrl, me.workspace.id, me.actor.id, id]))
  const root = resolve(directory)
  if (!privateFile(root, true)) {
    if (action !== 'pull') invalid('Pull first')
    mkdirSync(root, { mode: 0o700 })
  }
  const index = join(root, '.koi-home.json')
  const base = privateFile(index) ? manifest.parse(parse(readFileSync(index, 'utf8'))) : null
  if (base ? base.target !== target : action !== 'pull' || readdirSync(root).length)
    invalid('Use an empty folder or the same identity and Bot / 请使用空目录或原身份与 Bot')
  const api = `/bots/${id}/home`
  const remote = await client.get<Home>(api)
  const tracked = new Map(base?.items.map((f) => [f.path, f]))
  const changes: HomeChange[] = []
  const writes = new Map<string, string>()
  const items = []
  const names = new Set<string>()
  for (const row of remote.items) {
    const { path, version, digest } = entry.parse(row)
    if (homeAccess(path, false) === 'denied') continue
    const folded = path.normalize().toLowerCase()
    if (names.has(folded)) invalid('Conflicting file names')
    names.add(folded)
    const prior = tracked.get(path)
    tracked.delete(path)
    let parent = root
    for (const part of path.split('/').slice(0, -1)) {
      parent = join(parent, part)
      if (!privateFile(parent, true) && action === 'pull') mkdirSync(parent, { mode: 0o700 })
    }
    const file = join(root, path)
    const content = privateFile(file) ? readFileSync(file, 'utf8') : null
    const local = content === null ? null : hash(content)
    const dirty = local !== (prior?.digest ?? null) && local !== digest
    const conflict = dirty && version !== (prior?.version ?? 0)
    items.push({ path, version, digest, dirty, conflict })
    if (action === 'pull') {
      if (conflict || (!digest && local))
        throw new ClientError(409, 'HOME_VERSION_CONFLICT', 'Review the local copy before pulling')
      if (!dirty && local !== digest && row.content !== null) {
        if (hash(row.content) !== digest) invalid('Digest mismatch')
        writes.set(file, row.content)
      }
    } else if (dirty && action !== 'status') {
      if (content === null || !prior || path === 'Memory.md')
        invalid('Only tracked, editable files can be pushed from disk')
      changes.push({ path, content, baseVersion: prior.version })
    }
  }
  if (tracked.size) invalid('File visibility changed. Review access and use a new directory.')
  if (action === 'pull') {
    for (const [path, text] of writes) save(path, text)
    save(index, JSON.stringify(manifest.parse({ target, items })))
  }
  if (!changes.length) return { items }
  const body = {
    changes,
    reason: z
      .string()
      .min(1)
      .parse(input.reason ?? 'CLI sync'),
  }
  return client.post<HomeResult>(api + '/' + action, body, z.string().optional().parse(input.idempotencyKey))
}
