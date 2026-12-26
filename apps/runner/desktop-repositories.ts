import { join } from 'node:path'
import { z } from 'zod'
import { repositoryAlias } from '../../packages/operations/onboarding.ts'
import { linkId } from './desktop-accounts.ts'
import type { DesktopConnection, DesktopStore } from './desktop-store.ts'
import type { createWorkspaces } from './desktop-workspaces.ts'
import { read, save } from './local.ts'

const entry = z.strictObject({
  id: z.uuid(),
  connection: z.uuid(),
  alias: repositoryAlias,
  base: z.string().regex(/^[0-9a-f]{40,64}$/),
  digest: z.hash('sha256'),
  generation: z.uuid(),
})
export type Share = z.infer<typeof entry>
const spec = entry.pick({ id: true, connection: true, base: true, digest: true })
const schema = z.array(entry).max(100)
export const shareCommand = z.discriminatedUnion('action', [
  spec.extend({ action: z.literal('share') }),
  z.strictObject({ action: z.literal('unshare'), generation: z.uuid() }),
])
export async function repositories(
  root: string,
  store: DesktopStore,
  call: ReturnType<typeof createWorkspaces>,
  verify: (reason: string) => Promise<boolean>,
) {
  const file = join(root, 'desktop-shares.json')
  let shares = (await read(file, schema)) ?? []
  let busy = false
  const list = (c: DesktopConnection) => shares.filter((s) => s.connection === linkId(c))
  const links = () =>
    store.connections().map((c) => ({ id: linkId(c), name: `${c.alias} · ${c.baseUrl} · ${c.workspace}` }))
  return {
    list,
    async handle(input: unknown) {
      const cmd = shareCommand.safeParse(input)
      if (!cmd.success) return { ...(await call(input)), links: links(), shares }
      if (busy) throw Error('BUSY')
      busy = true
      try {
        const c = cmd.data
        let next: Share[]
        if (c.action === 'unshare') next = shares.filter((e) => e.generation !== c.generation)
        else {
          const target = links().find((l) => l.id === c.connection)
          const view = await call({ action: 'preview', id: c.id, selection: [], ref: c.base })
          const alias = repositoryAlias.parse(view.sources.find((s) => s.id === c.id)?.name)
          if (
            !target ||
            !view.review ||
            view.review.digest !== c.digest ||
            view.review.base !== c.base ||
            shares.some((s) => s.connection === c.connection && s.alias === alias)
          )
            throw Error('STALE')
          if (
            !(await verify(`approve:Publish repository alias / 公开仓库别名 · ${alias} · ${c.base} · ${target.name}`))
          )
            throw Error('DENIED')
          if (!links().some((l) => l.id === c.connection)) throw Error('STALE')
          next = schema.parse([
            ...shares,
            {
              ...spec.parse({ id: c.id, connection: c.connection, digest: c.digest, base: c.base }),
              generation: crypto.randomUUID(),
              alias,
            },
          ])
        }
        await save(file, next)
        shares = next
        return { ...(await call({ action: 'list' })), links: links(), shares }
      } finally {
        busy = false
      }
    },
    async prepare(c: DesktopConnection, s: Share, run: string) {
      if (!list(c).some((entry) => entry.generation === s.generation)) throw Error('STALE')
      const view = await call({ action: 'create', id: s.id, ref: s.base, selection: [], name: run, digest: s.digest })
      const w = view.items[0]
      if (
        !w ||
        w.name !== run ||
        w.source !== s.id ||
        w.base !== s.base ||
        w.reason !== 'open' ||
        w.changes !== 0 ||
        !list(c).some((entry) => entry.generation === s.generation)
      )
        throw Error('STALE')
      return {
        cwd: w.cwd,
        id: w.id,
        async finish(success: boolean) {
          const diff = (await call({ action: 'diff', id: w.id })).review
          if (!diff || diff.bytes > 48000) throw Error('REVIEW_REQUIRED')
          await call({ action: 'finish', id: w.id, outcome: success ? 'success' : 'failed' })
          return diff
        },
      }
    },
  }
}
export type Repositories = Awaited<ReturnType<typeof repositories>>
