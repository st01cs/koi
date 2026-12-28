import { randomBytes, randomUUID, X509Certificate } from 'node:crypto'
import { link, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { setDefaultCACertificates } from 'node:tls'
import { z } from 'zod'
import { profile, projectScope, repositoryAlias } from '../../packages/operations/onboarding.ts'
import { pair, report } from '../../packages/operations/routing.ts'
import { Client, ClientError } from '../../packages/sdk/index.ts'
import { localProfile, localSource, scanProfiles } from './discovery.ts'
import { bounded, endpoint, privatePath } from './shared.ts'

export const version = '1.4.1'
const identity = endpoint.extend({ deviceId: z.uuid() })
const expires = z.iso.datetime()
const session = identity.extend({
  caCert: z.string().max(16384).optional(),
  credential: report.shape.credential,
  validUntil: expires,
  pending: z.strictObject({ nextCredential: report.shape.credential, requestedAt: expires }).optional(),
})
export type Session = z.infer<typeof session>
const inventory = z.strictObject({ profiles: z.array(localProfile).max(100), scannedAt: expires })
const repository = z.strictObject({
  alias: repositoryAlias,
  path: z.string().refine(isAbsolute),
  directWrite: z.boolean().default(false),
})
const account = z.strictObject({
  botId: z.uuid(),
  agentId: z.uuid(),
  profile: profile.shape.key,
  fingerprint: profile.shape.fingerprint,
  trustedHost: z.boolean(),
})
const source = repository.extend({
  identity: z.string(),
  baseline: z.string().min(1).max(256).optional(),
  snapshot: z.array(z.string().min(1)).max(100).optional(),
})
const pin = z.strictObject({ projectId: z.uuid(), bindingId: z.uuid() })
const grant = account
  .extend({
    capabilities: z.strictObject({ chat: z.literal(true), work: z.boolean(), background: z.boolean() }),
    projectScope,
    scopeId: z.uuid().optional(),
    pinnedBinding: pin.optional(),
    repositories: z.array(pin.extend({ source })).max(1),
  })
  .refine((g) => {
    const { projectScope: scope, capabilities: cap, scopeId, pinnedBinding, repositories } = g
    if (cap.work !== (scope.type !== 'none') || (cap.background && !cap.work)) return false
    const exact = pinnedBinding ?? repositories[0]
    if (!exact) return scope.type === 'none' || !!scopeId
    return (
      !(pinnedBinding && repositories.length) &&
      scope.type === 'selected' &&
      scope.projectIds.length === 1 &&
      scope.projectIds[0] === exact.projectId
    )
  })
export type Grant = z.infer<typeof grant>
const legacyGrant = account
  .extend({
    bindingId: z.uuid().optional(),
    projectId: z.uuid().optional(),
    mode: z.enum(['scratch', 'worktree', 'checkout']).optional(),
    source: source.optional(),
  })
  .transform(({ projectId, bindingId, mode, source, ...base }): Grant => {
    const exact = projectId && bindingId ? { projectId, bindingId } : undefined
    const scratch = mode === 'scratch' && !source
    const repo = source && mode === (source.directWrite ? 'checkout' : 'worktree')
    const work = !!(exact && (scratch || repo))
    return {
      ...base,
      capabilities: { chat: true, work, background: false },
      projectScope: work ? { type: 'selected', projectIds: [exact.projectId] } : { type: 'none' },
      ...(exact && scratch && { pinnedBinding: exact }),
      repositories: exact && repo ? [{ ...exact, source }] : [],
    }
  })
export const sources = z.strictObject({
  repositories: z
    .array(repository)
    .max(100)
    .refine((rows) => new Set(rows.map((r) => r.alias)).size === rows.length)
    .optional(),
  directories: z.array(z.string().refine(isAbsolute)).max(100).optional(),
  extra: z.array(localSource).max(96).optional(),
})
export class LocalError extends Error {}

// The CLI runs one device per process. Configure TLS before the first SDK request,
// including in a freshly started user service. Never export trust to engine processes.
export function deviceClient({
  baseUrl,
  workspace,
  caCert,
}: {
  baseUrl: string
  workspace: string
  caCert?: string | undefined
}) {
  if (caCert !== undefined) {
    if (!baseUrl.startsWith('https://')) throw new LocalError('--ca-cert requires HTTPS.')
    const ca = runnerCA(caCert)
    setDefaultCACertificates([ca.toString()])
  }
  return new Client({ baseUrl, workspace, version: 'v2' })
}
export function runnerCA(pem: string) {
  if (
    pem.length <= 16384 &&
    /^-----BEGIN CERTIFICATE-----[a-zA-Z0-9+/=\r\n]+-----END CERTIFICATE-----$/.test(pem.trim())
  ) {
    try {
      const cert = new X509Certificate(pem.trim())
      if (
        cert.ca &&
        cert.verify(cert.publicKey) &&
        cert.validFromDate.getTime() <= Date.now() &&
        Date.now() < cert.validToDate.getTime()
      )
        return cert
    } catch {
      /* Invalid PEM */
    }
  }
  throw new LocalError('Expected one valid PEM root CA certificate, without any private key.')
}
export async function readCA(file: string) {
  const info = await stat(file).catch(() => undefined)
  if (!info?.isFile() || info.size > 16384) throw new LocalError('Check the --ca-cert file.')
  return runnerCA(await readFile(file, 'utf8')).toString()
}

export async function directory(root: string) {
  await mkdir(root, { mode: 0o700, recursive: true })
  await privatePath(root, true)
  return realpath(root)
}
export async function read<T>(path: string, schema: z.ZodType<T>) {
  try {
    await privatePath(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  return schema.parse(JSON.parse(await readFile(path, 'utf8')))
}
export async function save(path: string, value: unknown) {
  const tmp = `${path}.${randomUUID()}.tmp`
  await writeFile(tmp, JSON.stringify(value), { mode: 0o600, flag: 'wx', flush: true })
  await rename(tmp, path)
}
const pid = z.int().positive()
export async function running(file: string) {
  const owner = await read(file, pid)
  if (!owner) return false
  try {
    process.kill(owner, 0)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
    throw error
  }
}
export async function exclusive<T>(file: string, work: () => Promise<T>) {
  const tmp = `${file}.${randomUUID()}`
  await save(tmp, process.pid)
  try {
    const prior = await read(file, pid)
    if (prior && (await running(file))) throw new LocalError('Already running. Stop it first.')
    // Publish a complete PID atomically. Never send a termination signal to a reused PID.
    if (prior) {
      const recovery = `${file}.stale-${prior}`
      await link(file, recovery)
      try {
        if ((await read(file, pid)) !== prior) throw new LocalError('Runner state changed. Retry.')
        await rm(file)
      } finally {
        await rm(recovery, { force: true })
      }
    }
    await link(tmp, file)
    try {
      return await work()
    } finally {
      await rm(file, { force: true })
    }
  } finally {
    await rm(tmp, { force: true })
  }
}
export class Local {
  constructor(readonly home: string) {}
  file(name: string) {
    return join(this.home, name)
  }
  session() {
    return read(this.file('session.json'), session)
  }
  async connected() {
    const device = await this.session()
    if (!device) throw new LocalError('Not paired. Use connect.')
    return device
  }
  async options() {
    const opts = await read(this.file('sources.json'), sources)
    return { ...(opts?.directories && { directories: opts.directories }), ...(opts?.extra && { extra: opts.extra }) }
  }
  async repositories() {
    const config = await read(this.file('sources.json'), sources)
    const entries = []
    for (const entry of config?.repositories ?? []) {
      try {
        const path = await realpath(entry.path)
        const info = await stat(path, { bigint: true })
        if (
          !info.isDirectory() ||
          path === '/' ||
          path === this.home ||
          path.startsWith(this.home + '/') ||
          this.home.startsWith(path + '/')
        )
          continue
        entries.push({ ...entry, path, identity: `${info.dev}:${info.ino}` })
      } catch {
        /* Unavailable repositories are not advertised or approved. */
      }
    }
    return entries
  }
  async grantsForExecution() {
    const repositories = await this.repositories()
    const grants = (await this.grants()).map((g) => {
      const source = g.repositories[0]?.source
      if (
        !source ||
        repositories.some(
          (r) =>
            r.alias === source.alias &&
            r.path === source.path &&
            r.identity === source.identity &&
            (!source.directWrite || r.directWrite),
        )
      )
        return g
      return { ...g, capabilities: { ...g.capabilities, work: false, background: false } }
    })
    return { grants, repositories }
  }
  async scan() {
    const profiles = await scanProfiles(await this.options())
    const cache = inventory.parse({ profiles, scannedAt: new Date().toISOString() })
    await save(this.file('inventory.json'), cache)
    return cache
  }
  async inventory() {
    const cache = await read(this.file('inventory.json'), inventory)
    if (cache && Date.now() - Date.parse(cache.scannedAt) < 7 * 86400000) return cache
  }
  async paused() {
    const until = await read(this.file('pause.json'), z.union([expires, z.literal('manual')]))
    return until && (until === 'manual' || Date.parse(until) > Date.now()) ? until : null
  }
  async grants() {
    return (await read(this.file('grants.json'), z.array(z.union([grant, legacyGrant])).max(100))) ?? []
  }
  async change(botId: string, key: string, allow?: { grant: Grant; previous: Grant | undefined; session: Session }) {
    return exclusive(this.file('grants.lock'), async () => {
      const device = await this.connected()
      const all = await this.grants()
      const entries = all.filter((g) => g.botId !== botId || g.profile !== key)
      if (allow) {
        const previous = all.filter((g) => g.botId === botId && g.profile === key)
        if (
          device.workspace !== allow.session.workspace ||
          device.deviceId !== allow.session.deviceId ||
          device.baseUrl !== allow.session.baseUrl ||
          previous.length > 1 ||
          JSON.stringify(previous[0]) !== JSON.stringify(allow.previous)
        )
          throw new LocalError('Device or approval changed. Review again.')
        entries.push(grant.parse(allow.grant))
      }
      await save(this.file('grants.json'), z.array(grant).max(100).parse(entries))
    })
  }
  async disconnect() {
    await exclusive(this.file('grants.lock'), async () => {
      for (const name of ['session.json', 'grants.json', 'last.json']) await rm(this.file(name), { force: true })
    })
  }
  async pair(input: unknown, code: string, caCert?: string) {
    const config = identity.parse(input)
    const api = deviceClient({ ...config, caCert })
    const old = await this.session()
    if (old && (old.baseUrl !== api.baseUrl || old.workspace !== config.workspace || old.deviceId !== config.deviceId))
      throw new LocalError('Different device. Disconnect first.')
    const response = await bounded(api.post(`/devices/${config.deviceId}/pair`, pair.parse({ pairCode: code })))
    const { credential, validUntil } = z
      .object({ runnerId: z.literal(config.deviceId), credential: report.shape.credential, validUntil: expires })
      .parse(response)
    await this.disconnect()
    await save(this.file('session.json'), { ...config, baseUrl: api.baseUrl, credential, validUntil, caCert })
  }
  async renew(current: Session, api: Client) {
    const {
      pending = { nextCredential: randomBytes(32).toString('base64url'), requestedAt: new Date().toISOString() },
      ...old
    } = current
    const file = this.file('session.json')
    await save(file, { ...old, pending })
    const path = `/devices/${old.deviceId}`
    let validUntil: string
    try {
      const response = await bounded(
        api.post(`${path}/renew`, { credential: old.credential, nextCredential: pending.nextCredential }),
      )
      validUntil = z.object({ validUntil: expires }).parse(response).validUntil
    } catch (error) {
      if (!denied(error)) throw error
      // A prior renewal may have committed just before a crash or a lost response.
      await bounded(
        api.post(
          `${path}/report`,
          report.parse({
            credential: pending.nextCredential,
            accepting: false,
            isolated: false,
            engines: [],
            tools: [],
            modes: [],
            approved: [],
            approvedAgents: [],
            slots: 1,
            os: process.platform,
            arch: process.arch,
          }),
        ),
      )
      validUntil = new Date(Date.parse(pending.requestedAt) + 30 * 86400000).toISOString()
    }
    const updated = { ...old, credential: pending.nextCredential, validUntil }
    await save(file, updated)
    return updated
  }
}
export function denied(error: unknown) {
  return error instanceof ClientError && error.status === 403 && error.code === 'DEVICE_DENIED'
}
