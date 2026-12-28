import { createHash, type KeyObject, verify } from 'node:crypto'
import { constants, lstatSync, readFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'
import { product } from '../../packages/contracts/index.ts'

const identity = `io.${product.name}.runner.development`
const request = z.strictObject({
  action: z.enum([
    'status',
    'install',
    'update',
    'rollback',
    'repair',
    'takeover',
    'service',
    'remove',
    'disconnect',
    'cleanup',
    'resetIdentity',
    'resetAll',
  ]),
})
export type DistributionAction = Exclude<z.infer<typeof request>['action'], 'status'>
type Options = {
  store?: { history(): readonly { state?: unknown }[]; connections(): readonly unknown[] }
  appPath?: string
  legacyRoot?: string
  publisher?: KeyObject
  previousBuild?: number
  pendingResults?: () => number
}
const manifest = z.strictObject({ payload: z.string(), signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/) })
const release = z.strictObject({
  id: z.literal(identity),
  channel: z.literal('development'),
  arch: z.literal(process.arch),
  platform: z.literal('darwin'),
  build: z.int().positive(),
  schema: z.literal(10),
  protocol: z.literal(1),
  safe: z.literal(true),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z
    .int()
    .positive()
    .max(2 ** 30),
})
const components = [
  'MacOS/runner',
  'MacOS/node',
  'MacOS/peer',
  'MacOS/guard',
  'MacOS/keychain',
  'MacOS/recover',
  'Resources/service.mjs',
  `Resources/${product.name}-runner`,
]
function inspect(app: string) {
  const contents = join(app, 'Contents')
  const absent = { version: null, build: null, missing: components, temporary: true }
  if (!isAbsolute(app) || !app.endsWith('.app') || !lstatSync(app, { throwIfNoEntry: false })?.isDirectory())
    return absent
  if (!lstatSync(contents, { throwIfNoEntry: false })?.isDirectory()) return absent
  const file = join(contents, 'Info.plist')
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat?.isFile() || stat.size > 65536) return absent
  // The development packager emits an XML plist. Unknown formats are not trusted.
  const xml = readFileSync(file, 'utf8')
  const field = (key: string) => new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`).exec(xml)?.[1] ?? ''
  const build = Number(field('CFBundleVersion'))
  const version = field('CFBundleShortVersionString')
  if (
    field('CFBundleIdentifier') !== identity ||
    !Number.isSafeInteger(build) ||
    build < 1 ||
    !/^\d+\.\d+\.\d+$/.test(version)
  )
    return absent
  const missing = components.filter((name) => {
    const path = join(contents, name)
    if (!lstatSync(dirname(path), { throwIfNoEntry: false })?.isDirectory()) return true
    const entry = lstatSync(path, { throwIfNoEntry: false })
    return !entry?.isFile() || !entry.size || (!name.endsWith('.mjs') && !(entry.mode & 0o111))
  })
  return {
    version,
    build,
    missing,
    temporary: !['/Applications', join(homedir(), 'Applications')].includes(dirname(app)),
  }
}
function legacy(path: string): 'unknown' | 'absent' | 'directory' | 'session' {
  if (!isAbsolute(path)) return 'unknown'
  const dir = lstatSync(path, { throwIfNoEntry: false })
  if (!dir) return 'absent'
  if (!dir.isDirectory()) return 'unknown'
  return lstatSync(join(path, 'session.json'), { throwIfNoEntry: false })?.isFile() ? 'session' : 'directory'
}
const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
async function checkPackage(root: string, action: string, options: Options, current: number | null) {
  const key = options.publisher
  if (key?.type !== 'public' || key.asymmetricKeyType !== 'ed25519') return 'signature' as const
  if (!isAbsolute(root) || !lstatSync(root).isDirectory()) return 'unsafe' as const
  const base = join(root, `distribution-${action}`)
  const file = await open(`${base}.json`, flags)
  let envelope: z.infer<typeof manifest>
  try {
    const s = await file.stat()
    if (!s.isFile() || s.nlink !== 1 || s.size > 65536) return 'unsafe' as const
    envelope = manifest.parse(JSON.parse(await file.readFile('utf8')))
  } finally {
    await file.close()
  }
  if (!verify(null, Buffer.from(envelope.payload), key, Buffer.from(envelope.signature, 'base64')))
    return 'signature' as const
  const parsed = release.safeParse(JSON.parse(envelope.payload))
  if (!parsed.success) return 'incompatible' as const
  const { build, sha256, bytes } = parsed.data
  if (
    !current ||
    (action === 'rollback' && (build !== options.previousBuild || build >= current)) ||
    (action === 'update' && build <= current) ||
    (action === 'repair' && build !== current) ||
    (action === 'install' && build < current)
  )
    return 'incompatible' as const
  const archive = await open(`${base}.zip`, flags)
  try {
    const s = await archive.stat()
    if (!s.isFile() || s.nlink !== 1 || s.size !== bytes) return 'integrity' as const
    const hash = createHash('sha256')
    let length = 0
    for await (const chunk of archive.createReadStream({ autoClose: false, end: bytes - 1 })) {
      length += chunk.length
      hash.update(chunk)
    }
    const after = await archive.stat()
    if (length !== bytes || hash.digest('hex') !== sha256 || after.ctimeMs !== s.ctimeMs) return 'integrity' as const
    return { build }
  } finally {
    await archive.close()
  }
}
function inventory(options: Options) {
  const app = inspect(options.appPath ?? resolve(process.execPath, '../../..'))
  const history = options.store?.history()
  const pending = options.pendingResults?.()
  return {
    ...app,
    legacy: legacy(
      options.legacyRoot ?? (process.env.KOI_RUNNER_HOME || join(homedir(), `.${product.name}`, 'runner')),
    ),
    connections: options.store?.connections().length ?? null,
    active: history?.filter((r) => r.state === 'active').length ?? null,
    uncertain:
      history?.filter((r) => !['active', 'completed', 'failed', 'cancelled'].includes(String(r.state))).length ?? null,
    truncated: !!history && history.length >= 100,
    pending: pending === undefined ? null : z.int().nonnegative().parse(pending),
    trustedPublisher:
      !!options.publisher && options.publisher.type === 'public' && options.publisher.asymmetricKeyType === 'ed25519',
  }
}
function blockers(info: ReturnType<typeof inventory>, action: DistributionAction) {
  const reasons: Reason[] = []
  if (info.active === null || info.uncertain || info.truncated) reasons.push('unknown')
  if (info.active) reasons.push('busy')
  if (info.pending !== 0) reasons.push('handoff')
  if (action === 'cleanup') reasons.push('protected')
  if (action === 'resetIdentity' || action === 'resetAll') reasons.push('authentication')
  if (action === 'takeover') reasons.push(info.legacy === 'absent' ? 'absent' : 'legacy')
  if (['update', 'rollback', 'install', 'repair'].includes(action)) {
    if (info.temporary) reasons.push('temporary')
    if (info.missing.length && action !== 'repair') reasons.push('damaged')
  }
  return reasons
}
type Reason =
  | 'unknown'
  | 'busy'
  | 'handoff'
  | 'protected'
  | 'authentication'
  | 'legacy'
  | 'absent'
  | 'temporary'
  | 'damaged'
  | 'signature'
  | 'unsafe'
  | 'incompatible'
  | 'integrity'
  | 'unavailable'
export type DistributionView = {
  planningOnly: true
  info: ReturnType<typeof inventory>
  action: DistributionAction | null
  blockers: Reason[]
  verifiedBuild: number | null
}
export function createDistribution(root: string, options: Options = {}) {
  return async (input: unknown): Promise<DistributionView | { error: 'invalid' | 'unavailable' }> => {
    const parsed = request.safeParse(input)
    if (!parsed.success) return { error: 'invalid' }
    const { action } = parsed.data
    try {
      const info = inventory(options)
      const view: DistributionView = {
        planningOnly: true,
        info,
        action: action === 'status' ? null : action,
        blockers: [],
        verifiedBuild: null,
      }
      if (action === 'status') return view
      if (['install', 'update', 'repair', 'rollback'].includes(action)) {
        try {
          const checked = await checkPackage(root, action, options, info.build)
          if (typeof checked === 'string') view.blockers.push(checked)
          else view.verifiedBuild = checked.build
        } catch {
          view.blockers.push('unavailable')
        }
        view.info = inventory(options)
        if (view.info.build !== info.build) {
          view.verifiedBuild = null
          view.blockers.push('incompatible')
        }
      }
      view.blockers.push(...blockers(view.info, action))
      return view
    } catch {
      return { error: 'unavailable' }
    }
  }
}
