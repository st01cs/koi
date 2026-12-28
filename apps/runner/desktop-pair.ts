import { desktopTransport, trustCommand, checkTLS, tlsError } from './desktop-tls.ts'
import { execFile } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { product } from '../../packages/contracts/index.ts'
import { type DesktopConnection, type DesktopStore, newSecretRef } from './desktop-store.ts'

const baseUrl = z
  .url()
  .transform((value) => new URL(value))
  .refine(
    (u) =>
      !u.username &&
      !u.password &&
      !/[?#]/.test(u.href) &&
      (u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))),
  )
  .transform((u) => u.href.replace(/\/+$/, ''))
const target = {
  baseUrl,
  workspace: z.uuid().toLowerCase(),
  deviceId: z.uuid().toLowerCase(),
  confirmed: z.literal(true),
}
const purpose = z.enum(['personal', 'shared'])
const proof = z.string().regex(/^[A-Za-z0-9_-]{32,128}$/)
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const review = z.object({
  ownerId: z.uuid(),
  ownerName: z.string(),
  workspaceName: z.string(),
  alias: z.string().min(1).max(100),
  purpose,
  pairUntil: z.iso.datetime(),
})
type Session = { id: string; baseUrl: string; verifier: string; expires: number }
type Reviewed = Session & Target & z.infer<typeof review>
const browserCommand = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('browserStart'), baseUrl }),
  z.strictObject({
    action: z.literal('browserReview'),
    id: z.uuid(),
    workspace: target.workspace,
    deviceId: target.deviceId,
  }),
  z.strictObject({ action: z.literal('browserCancel'), id: z.uuid() }),
  z.strictObject({ action: z.literal('browserConfirm'), id: z.uuid(), confirmed: z.literal(true) }),
])
const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('connections') }),
  z.strictObject({
    ...target,
    action: z.literal('connect'),
    pairCode: proof,
    alias: z.string().trim().min(1).max(128),
    purpose,
  }),
  z.strictObject({ ...target, action: z.enum(['rotate', 'disconnect']) }),
])
const secret = z.object({ credential: proof, validUntil: z.iso.datetime() })
type Secret = z.infer<typeof secret>
type Target = Pick<DesktopConnection, 'baseUrl' | 'workspace' | 'deviceId'>
function account({ baseUrl, workspace, deviceId, ownerId, purpose, secretRef }: DesktopConnection) {
  return createHash('sha256')
    .update(JSON.stringify([baseUrl, workspace, deviceId, ownerId, purpose, secretRef]))
    .digest('hex')
}
export function keychain(
  op: 'add' | 'get' | 'delete',
  key: string,
  value?: Secret | { token: string },
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      join(dirname(process.execPath), 'keychain'),
      [op, key],
      { timeout: 8000, maxBuffer: 4096, env: {} },
      (err, out) => {
        if (err?.code === 3 && op === 'get') return resolve(null)
        if (err) return reject(Error('KEYCHAIN_UNAVAILABLE'))
        try {
          resolve(op === 'get' ? JSON.parse(out) : undefined)
        } catch {
          reject(Error('KEYCHAIN_INVALID'))
        }
      },
    )
    child.stdin?.on('error', () => reject(Error('KEYCHAIN_UNAVAILABLE'))).end(value ? JSON.stringify(value) : '')
  })
}
class PairFailure extends Error {
  constructor(readonly problem: string) {
    super('PAIRING_FAILED')
  }
}
export function createPairing(store: DesktopStore, vault: typeof keychain = keychain) {
  const send = desktopTransport(store)
  async function post(c: Target, path: 'pair' | 'renew', body: object) {
    const response = await send(`${c.baseUrl}${product.apiV2}/devices/${c.deviceId}/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': c.workspace },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    })
    if (!response.ok) throw new PairFailure(response.status === 403 ? 'denied' : 'service')
    const data: unknown = await response.json()
    z.object({ runnerId: z.literal(c.deviceId) }).parse(data)
    return data
  }
  async function revoke(c: Target, credential: string) {
    try {
      return z
        .object({ disconnected: z.literal(true) })
        .safeParse(await post(c, 'renew', { credential, disconnect: true })).success
    } catch {
      return false
    }
  }

  const busy = new Set<string>()
  const scope = (c: Target) => JSON.stringify([c.baseUrl, c.workspace])
  const find = (c: Target) => store.connections().find((row) => scope(row) === scope(c))
  async function read(c: DesktopConnection) {
    const value = await vault('get', account(c))
    if (value === null) return null
    const parsed = secret.safeParse(value)
    if (!parsed.success) throw Error('KEYCHAIN_INVALID')
    return parsed.data
  }
  async function list() {
    return Promise.all(
      store.connections().map(async (c) => {
        const { secretRef: _, ...info } = c
        const saved = await read(c).catch(() => null)
        return { ...info, validUntil: saved?.validUntil ?? null }
      }),
    )
  }
  async function install(c: Omit<DesktopConnection, 'secretRef'>, value: Secret, old?: DesktopConnection) {
    const next = { ...c, secretRef: newSecretRef() }
    try {
      await vault('add', account(next), value)
      try {
        if (old) store.rotateSecret(old.secretRef, next.secretRef)
        else store.saveConnection(next)
      } catch (error) {
        await vault('delete', account(next))
        throw error
      }
    } catch (error) {
      await revoke(c, value.credential)
      throw error
    }
    if (old) await vault('delete', account(old))
  }
  async function rotate(c: DesktopConnection, saved: Secret) {
    if (store.waiting(c.secretRef)) throw Error('DELIVERY_PENDING')
    const credential = randomBytes(32).toString('base64url')
    const result = await post(c, 'renew', { credential: saved.credential, nextCredential: credential })
    const { validUntil } = secret.pick({ validUntil: true }).parse(result)
    await install(c, { credential, validUntil }, c)
    return credential
  }
  let session: Session | Reviewed | undefined
  async function browser(cmd: z.infer<typeof browserCommand>) {
    if (cmd.action === 'browserStart') {
      const verifier = randomBytes(32).toString('hex')
      const id = randomUUID(),
        expires = Date.now() + 600000
      session = { id, verifier, expires, baseUrl: cmd.baseUrl }
      setTimeout(() => {
        if (session?.id === id) session = undefined
      }, 600000).unref()
      return { id, baseUrl: cmd.baseUrl, challenge: hash(hash(verifier)), expires }
    }
    const current = session
    if (!current || current.id !== cmd.id || current.expires <= Date.now()) throw Error('PAIRING_EXPIRED')
    const reviewProof = hash(current.verifier)
    if (cmd.action === 'browserCancel') {
      session = undefined
      if ('deviceId' in current) await post(current, 'pair', { step: 'cancel', reviewProof })
      return { cancelled: true }
    }
    if (cmd.action === 'browserReview') {
      if ('deviceId' in current) throw Error('ALREADY_REVIEWED')
      const target = { baseUrl: current.baseUrl, workspace: cmd.workspace, deviceId: cmd.deviceId }
      if (find(target)) throw Error('ALREADY_CONNECTED')
      const details = review.parse(await post(target, 'pair', { step: 'review', reviewProof }))
      const expires = Math.min(current.expires, Date.parse(details.pairUntil))
      if (session !== current || expires <= Date.now()) throw Error('PAIRING_EXPIRED')
      session = { ...current, ...target, ...details, expires }
      return { ...target, ...details, expires }
    }
    if (!('deviceId' in current)) throw Error('REVIEW_REQUIRED')
    const key = scope(current)
    if (busy.has(key) || find(current)) throw Error('CONNECTION_BUSY')
    session = undefined
    busy.add(key)
    try {
      const { baseUrl, workspace, deviceId, alias, purpose, ownerId, verifier } = current
      const result = await post(current, 'pair', { step: 'confirm', verifier, alias, purpose, ownerId })
      const value = secret.parse(result)
      if (!z.object({ ownerId: z.literal(ownerId), purpose: z.literal(purpose) }).safeParse(result).success) {
        await revoke(current, value.credential)
        throw Error('DEVICE_CHANGED')
      }
      await install({ baseUrl, workspace, deviceId, alias, purpose, ownerId }, value)
      return { connections: await list() }
    } finally {
      busy.delete(key)
    }
  }
  async function handle(input: unknown): Promise<unknown> {
    const step = browserCommand.safeParse(input)
    if (step.success)
      return browser(step.data).catch((error) => {
        if (error instanceof PairFailure) throw error
        if (error instanceof Error && error.message === 'PAIRING_EXPIRED') throw new PairFailure('expired')
        if (error instanceof Error && error.message === 'ALREADY_CONNECTED') throw new PairFailure('connected')
        if (error instanceof TypeError || error?.code || error?.name === 'TimeoutError')
          throw new PairFailure(tlsError(error))
        throw Error('PAIRING_FAILED')
      })
    const parsed = command.safeParse(input)
    if (!parsed.success) throw Error('INVALID_PAIR_COMMAND')
    const cmd = parsed.data
    if (cmd.action === 'connections') return { connections: await list() }
    const key = scope(cmd)
    if (busy.has(key)) throw Error('CONNECTION_BUSY')
    busy.add(key)
    try {
      const old = find(cmd)
      if (old && old.deviceId !== cmd.deviceId) throw Error('DEVICE_CHANGED')
      let revocationConfirmed: boolean | undefined
      if (cmd.action === 'connect') {
        const { baseUrl, workspace, deviceId, pairCode, purpose, alias } = cmd
        if (old && store.waiting(old.secretRef)) throw Error('DELIVERY_PENDING')
        if (old && old.purpose !== purpose) throw Error('DEVICE_CHANGED')
        const response = await post(cmd, 'pair', { pairCode, purpose })
        const { ownerId } = z.object({ ownerId: z.uuid(), purpose: z.literal(purpose) }).parse(response)
        const value = secret.parse(response)
        if (old && old.ownerId !== ownerId) {
          await revoke(cmd, value.credential)
          throw Error('OWNER_CHANGED')
        }
        await install(old ?? { baseUrl, workspace, deviceId, purpose, alias, ownerId }, value, old)
      } else {
        if (!old) throw Error('CONNECTION_MISSING')
        const saved = await read(old)
        if (cmd.action === 'rotate') {
          if (!saved) throw Error('CREDENTIAL_MISSING')
          await rotate(old, saved)
        } else {
          revocationConfirmed = saved ? await revoke(old, saved.credential) : false
          await vault('delete', account(old))
          store.removeConnection(old.secretRef)
        }
      }
      return { connections: await list(), ...(revocationConfirmed === undefined ? {} : { revocationConfirmed }) }
    } catch {
      throw Error('PAIRING_FAILED')
    } finally {
      busy.delete(key)
    }
  }
  async function withCredential<T>(connection: DesktopConnection, use: (credential: string) => Promise<T>): Promise<T> {
    const c = find(connection)
    if (!c || account(c) !== account(connection) || busy.has(scope(c))) throw Error('STALE_CONNECTION')
    const saved = await read(c)
    if (!saved || Date.parse(saved.validUntil) <= Date.now()) throw Error('CREDENTIAL_EXPIRED')
    const key = scope(c)
    if (busy.has(key) || find(c)?.secretRef !== c.secretRef) throw Error('STALE_CONNECTION')
    if (Date.parse(saved.validUntil) > Date.now() + 86400000 || store.waiting(c.secretRef)) return use(saved.credential)
    busy.add(key)
    let credential: string
    try {
      credential = await rotate(c, saved)
    } catch {
      throw Error('RENEW_FAILED')
    } finally {
      busy.delete(key)
    }
    return use(credential)
  }
  async function gui(input: unknown) {
    const trust = await trustCommand(store, input)
    if (trust) return trust
    const parsed = browserCommand.or(command).safeParse(input)
    if (parsed.success && (parsed.data.action === 'browserStart' || parsed.data.action === 'connect')) {
      try {
        await checkTLS(store, parsed.data.baseUrl)
      } catch (error) {
        return { problem: tlsError(error) }
      }
    }
    try {
      return await handle(input)
    } catch (error) {
      if (error instanceof PairFailure) return { problem: error.problem }
      throw error
    }
  }
  return { handle, gui, withCredential }
}
