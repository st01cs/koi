import { createHash, randomUUID } from 'node:crypto'
import { existsSync, fstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import { Client, ClientError, type Me } from '../../packages/sdk/index.ts'

const env = process.env
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const identifier = z.string().regex(/^[\w-]{1,128}$/)
const projectSchema = z.strictObject({
  baseUrl: z.string().optional(),
  workspace: identifier.optional(),
  project: identifier.optional(),
})
const profileSchema = projectSchema.extend({ token: z.string().min(1) })
const sessionSchema = z.strictObject({ issueId: identifier, runId: identifier.optional() })
const home = resolve(env.CLI_HOME ?? join(homedir(), '.config', 'work-client'))
const root = process.cwd()
const projectFile = join(root, '.work.json')
const trustFile = join(home, 'trusted', hash(projectFile))
const read = (file: string) => readFileSync(file, 'utf8')
export function invalid(message: string): never {
  throw new ClientError(400, 'INVALID_INPUT', message)
}
export function parse(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    invalid('Expected JSON / 需要 JSON')
  }
}
function save(file: string, value: unknown) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const tmp = file + '.' + randomUUID()
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
  renameSync(tmp, file)
}
export function origin(value: string) {
  const url = URL.parse(value)
  if (
    !url ||
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    invalid('Expected API origin / 需要 API 源地址')
  return url.origin
}
export const defaultUrl = 'http://127.0.0.1:4310'
export function trust() {
  const contents = read(projectFile)
  const target = projectSchema.parse(parse(contents))
  if (target.baseUrl) origin(target.baseUrl)
  save(trustFile, hash(contents))
  return target
}
export function apiVersion(v2 = false) {
  return v2 ? 'v2' : z.enum(['v1', 'v2']).parse(env.KOI_API_VERSION ?? 'v1')
}
export type Options = {
  v2?: boolean
  server?: string
  profile?: string
  workspace?: string
  project?: string
  session?: string
}
export function settings(options: Options = {}) {
  const profile = identifier.parse(options.profile ?? env.CLI_PROFILE ?? 'default')
  const file = join(home, 'profiles', profile + '.json')
  const saved = existsSync(file) ? profileSchema.parse(parse(read(file))) : undefined
  const contents = existsSync(trustFile) && existsSync(projectFile) ? read(projectFile) : undefined
  const trusted = contents !== undefined && parse(read(trustFile)) === hash(contents)
  const local = trusted ? projectSchema.parse(parse(contents)) : undefined
  const baseUrl = origin(options.server ?? env.API_URL ?? local?.baseUrl ?? saved?.baseUrl ?? defaultUrl)
  const stored = saved?.baseUrl === baseUrl ? saved : undefined
  const trustedTarget = !local?.baseUrl || origin(local.baseUrl) === baseUrl ? local : undefined
  const workspace = options.workspace ?? env.WORKSPACE_ID ?? trustedTarget?.workspace ?? stored?.workspace
  const project = options.project ?? env.PROJECT_ID ?? trustedTarget?.project ?? stored?.project
  // An inherited credential is valid only for the origin to which the environment bound it.
  const token = (origin(env.API_URL ?? defaultUrl) === baseUrl ? env.API_TOKEN : undefined) ?? stored?.token
  const version = apiVersion(options.v2)
  const client = new Client({ baseUrl, version, ...(workspace ? { workspace } : {}), ...(token ? { token } : {}) })
  const current = { baseUrl, version, workspace, project, profile, trusted, authenticated: Boolean(token) }
  const slot = identifier.parse(
    options.session ?? env.WORK_SESSION ?? `terminal-${process.stdin.isTTY ? fstatSync(0).rdev : process.ppid}`,
  )
  const sessions = join(
    home,
    'sessions',
    hash(JSON.stringify([root, profile, baseUrl, workspace, token, ...(version === 'v2' ? [version] : [])])),
  )
  const selected = join(sessions, slot + '.json')
  return {
    client,
    current,
    async login(credential: string) {
      if (!credential) invalid('Provide a bearer token on stdin / 请通过标准输入提供凭证')
      client.token = credential
      const me = await client.get<Me>('/me')
      if (workspace && me.workspace?.id !== workspace)
        throw new ClientError(403, 'WORKSPACE_DENIED', 'Credential cannot select this workspace')
      save(file, { baseUrl, workspace: workspace ?? me.workspace?.id, project, token: credential })
      return { actor: me.actor, workspace: me.workspace, profile, baseUrl }
    },
    logout() {
      rmSync(file, { force: true })
      return { profile, removed: true }
    },
    session() {
      return existsSync(selected) ? sessionSchema.parse(parse(read(selected))) : undefined
    },
    select(value: unknown) {
      const session = sessionSchema.parse(value)
      save(selected, session)
      return { slot, ...session }
    },
    clear() {
      rmSync(selected, { force: true })
      return { slot, cleared: true }
    },
  }
}
