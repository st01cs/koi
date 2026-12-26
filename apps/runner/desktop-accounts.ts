import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { engine, modelName } from '../../packages/operations/onboarding.ts'
import { keychain } from './desktop-pair.ts'
import { identity } from './desktop-runtime-tools.ts'
import type { DesktopConnection, DesktopStore } from './desktop-store.ts'
import { localSource } from './discovery.ts'

const fixedModel = modelName
  .refine((m) => !['auto', 'local'].includes(m) && !m.includes('..') && !m.includes('://'))
  .optional()
const token = z.string().regex(/^[!-~]{12,2048}$/)
export const accountAction = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('addAccount'),
    engine,
    name: localSource.shape.name,
    token,
    fixedModel,
    connection: z.uuid(),
  }),
  z.strictObject({ action: z.literal('deleteAccount'), id: z.uuid() }),
])
export const accountSchema = z.strictObject({
  id: z.uuid(),
  name: localSource.shape.name,
  engine,
  connection: z.uuid(),
  accountId: z.uuid(),
  fixedModel,
})
export type Account = z.infer<typeof accountSchema>
export const linkId = (c: DesktopConnection) =>
  identity('linked', c.baseUrl, c.workspace, c.deviceId, c.ownerId, c.purpose, c.secretRef)
const address = (account: Account) =>
  createHash('sha256')
    .update('engine:' + JSON.stringify(accountSchema.parse(account)))
    .digest('hex')
export function createAccounts(store: DesktopStore, verify: (reason: string) => Promise<boolean>, vault = keychain) {
  let busy = false
  const list = () => store.accounts().map((a) => accountSchema.parse(a))
  const links = () =>
    store.connections().map((c) => ({ id: linkId(c), alias: c.alias, baseUrl: c.baseUrl, workspace: c.workspace }))
  return {
    list,
    links,
    async read(a: Account) {
      if (!list().some((row) => address(row) === address(a)) || !links().some((l) => l.id === a.connection))
        throw Error('STALE')
      const secret = z.strictObject({ token }).parse(await vault('get', address(a)))
      if (identity('account', secret.token) !== a.accountId) throw Error('STALE')
      return secret.token
    },
    async handle(input: unknown) {
      const cmd = accountAction.parse(input)
      if (busy) throw Error('BUSY')
      busy = true
      try {
        if (cmd.action === 'deleteAccount') {
          const a = list().find((row) => row.id === cmd.id)
          if (!a || !(await verify(`approve:Delete Keychain entry / 删除本机密钥 · ${a.engine} · ${a.name}`)))
            throw Error('DENIED')
          await vault('delete', address(a))
          store.deleteAccount(a.id)
          return
        }
        if (
          cmd.fixedModel &&
          (cmd.fixedModel.includes(cmd.token) ||
            (cmd.engine === 'opencode' && !/^openai\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(cmd.fixedModel)))
        )
          throw Error('DENIED')
        if (cmd.name.includes(cmd.token)) throw Error('DENIED')
        const link = links().find((l) => l.id === cmd.connection)
        if (
          !link ||
          list().length >= 32 ||
          !(await verify(
            `approve:Save API key / 保存本机密钥 · ${cmd.engine} · ${cmd.fixedModel ?? 'local'} · ${link.baseUrl} · ${link.workspace}`,
          ))
        )
          throw Error('DENIED')
        const a = accountSchema.parse({
          id: randomUUID(),
          name: cmd.name,
          engine: cmd.engine,
          connection: cmd.connection,
          accountId: identity('account', cmd.token),
          ...(cmd.fixedModel && { fixedModel: cmd.fixedModel }),
        })
        await vault('add', address(a), { token: cmd.token })
        try {
          if (!links().some((l) => l.id === a.connection)) throw Error('STALE')
          store.addAccount(a.id, a)
        } catch (error) {
          await vault('delete', address(a))
          throw error
        }
      } finally {
        busy = false
      }
    },
  }
}
export type Accounts = ReturnType<typeof createAccounts>
