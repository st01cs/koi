import { createHash, randomUUID } from 'node:crypto'
import { lstat, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { read, save } from './local.ts'
import { privatePath } from './shared.ts'

// Only the trusted platform adapter may publish this short-lived, authorized subset.
const id = z.uuid()
const material = z
  .string()
  .max(8000)
  .refine(
    (v) =>
      Buffer.byteLength(v) <= 8000 &&
      !/\0|PRIVATE KEY|password|secret|token|api[_-]?key|authorization|Bearer |ghp_|github_pat_|sk-|AKIA|:\/\/[^/\s]+:[^/\s]+@/i.test(
        v,
      ),
  )
export const publication = z.strictObject({
  space: id,
  bot: id,
  agent: id,
  id,
  version: z.int().positive(),
  name: z.string().regex(/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]{0,100}\.(?:txt|md)$/iu),
  content: material,
  expires: z.int().positive(),
  allowExport: z.boolean(),
})
const cached = z.strictObject({
  version: z.int().positive(),
  at: z.int(),
  file: id,
  hash: z.string().regex(/^[a-f0-9]{64}$/),
})
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
export const homeCommand = z.strictObject({
  action: z.literal('home'),
  key: z.string().regex(/^[a-f0-9]{64}$/),
  operation: z.enum(['compare', 'sync', 'export']),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
})
export type HomeCommand = z.infer<typeof homeCommand>
export type HomeView = {
  homes: (Omit<z.infer<typeof publication>, 'content'> & {
    key: string
    localVersion: number | null
    synced: number | null
    conflict: boolean
    digest: string
    bytes: number
  })[]
  comparison?: { local: string; published: string }
  result?: string
}
export type HomeFeed = () => z.infer<typeof publication>[]
export async function homes(feed: HomeFeed, dir: string, c?: HomeCommand): Promise<HomeView> {
  const view: HomeView = { homes: [] }
  let matched = false
  const authorized = () =>
    z
      .array(publication)
      .max(32)
      .parse(feed())
      .filter((p) => p.expires > Date.now() && p.expires <= Date.now() + 300000)
  const entries = authorized()
  const seen = new Set<string>()
  for (const entry of entries) {
    const { content, ...meta } = entry,
      key = hash(JSON.stringify([entry.space, entry.bot, entry.agent, entry.id]))
    if (seen.has(key)) throw Error('DUPLICATE_HOME')
    seen.add(key)
    const index = join(dir, `home-${key}.json`)
    const cache = await read(index, cached)
    let local = ''
    if (cache) {
      const path = join(dir, `home-${key}-${cache.file}.txt`)
      await privatePath(path)
      const stat = await lstat(path)
      if (stat.nlink !== 1 || stat.size > 8000) throw Error('INVALID_HOME')
      local = material.parse(new TextDecoder('utf-8', { fatal: true }).decode(await readFile(path)))
    }
    const digest = hash(JSON.stringify([meta.version, key, content, local, cache, meta.allowExport]))
    if (c?.key === key) {
      if (
        digest !== c.digest ||
        meta.expires <= Date.now() ||
        !authorized().some(
          (item) =>
            item.id === entry.id &&
            item.version === entry.version &&
            item.content === entry.content &&
            item.agent === entry.agent &&
            item.bot === entry.bot &&
            item.space === entry.space &&
            item.allowExport === entry.allowExport,
        )
      )
        throw Error('HOME_CHANGED')
      matched = true
      if (c.operation === 'compare') view.comparison = { local, published: content }
      else if (c.operation === 'export') {
        if (!cache || !meta.allowExport) throw Error('NO_EXPORT')
        view.result = join(dir, `export-${randomUUID()}.txt`)
        await writeFile(view.result, local, { mode: 0o600, flag: 'wx', flush: true })
      } else {
        if (cache && (cache.version > meta.version || (cache.version === meta.version && cache.hash !== hash(content))))
          throw Error('STALE_HOME')
        const file = randomUUID(),
          path = join(dir, `home-${key}-${file}.txt`)
        await writeFile(path, content, { mode: 0o400, flag: 'wx', flush: true })
        if (cache) view.result = join(dir, `home-${key}-${cache.file}.txt`)
        await save(index, { version: meta.version, at: Date.now(), file, hash: hash(content) })
        return { ...(await homes(feed, dir)), ...(view.result ? { result: view.result } : {}) }
      }
    }
    view.homes.push({
      ...meta,
      key,
      digest,
      localVersion: cache?.version ?? null,
      synced: cache?.at ?? null,
      conflict: !!cache && cache.hash !== hash(local),
      bytes: Buffer.byteLength(local),
    })
  }
  if (c && !matched) throw Error('NO_HOME')
  return view
}
