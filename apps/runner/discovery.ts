import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { parse as parseToml, TomlError } from 'smol-toml'
import { z } from 'zod'
import { engine, modelName, type Profile, profile } from '../../packages/operations/onboarding.ts'
import { bindProvider, type CodexProvider, selectedProvider } from './codex-provider.ts'

export type { Profile }

const scanReason = z.enum([
  'VERSION_CHECK',
  'CONFIG_ACCESS',
  'CONFIG_INVALID',
  'CUSTOM_PROVIDER',
  'PROVIDER_AUTH',
  'PROVIDER_OPTIONS',
  'CUSTOM_ENDPOINT',
  'NAMED_PROFILE',
  'MODEL_INVALID',
  'AUTH_ACCESS',
  'PROBE_FAILED',
])
export const localProfile = profile.extend({ reason: scanReason.optional() })
export const scanHints: Record<z.infer<typeof scanReason>, string> = {
  VERSION_CHECK: 'Check the CLI with --version as the Runner user.',
  CONFIG_ACCESS: 'Check the config directory and file ownership, permissions, links and size.',
  CONFIG_INVALID: 'Check local configuration syntax and settings.',
  CUSTOM_PROVIDER: 'Check the active provider and its matching configuration table.',
  PROVIDER_AUTH: 'Check the selected credential and environment variable references.',
  PROVIDER_OPTIONS: 'Cached result from an earlier Runner. Run koi-runner scan again.',
  CUSTOM_ENDPOINT:
    'Check base_url and conflicting endpoint overrides. Use HTTPS without credentials or a query string, or loopback HTTP with a port.',
  NAMED_PROFILE: 'A named Codex profile is selected. Use a separate default configuration.',
  MODEL_INVALID: 'Check the configured model name.',
  AUTH_ACCESS: 'Check the login file. It must be a private, regular file owned by the Runner user (mode 0600).',
  PROBE_FAILED: 'Check the CLI and account access as the Runner user.',
}
class Unsupported extends Error {
  constructor(readonly reason: z.infer<typeof scanReason>) {
    super(reason)
  }
}

export type Engine = Profile['engine']
const absolute = z.string().refine(isAbsolute)
const publicValue = (value: string) =>
  !/(?:sk-|ghp_|github_pat_)[a-zA-Z0-9_-]{10,}|(?:https?:|file:)\/\/|\.\.(?:\/|\\)/i.test(value)
export const localSource = z.strictObject({
  engine,
  key: profile.shape.key.refine(publicValue),
  name: profile.shape.name.refine((value) => publicValue(value) && !/[/\\@]/.test(value)),
  binary: absolute,
  auth: profile.shape.auth,
  keyEnv: z
    .string()
    .regex(/^[A-Z_][A-Z_0-9]{0,99}$/)
    .optional(),
  configDir: absolute.optional(),
  model: modelName.optional(),
  endpoint: z
    .string()
    .max(300)
    .regex(/^https:\/\/[a-zA-Z0-9.-]+(:\d{1,5})?(\/[\w./-]*)?$/)
    .optional(),
})
export type LocalSource = z.infer<typeof localSource>
export type DiscoveryOptions = { directories?: string[]; env?: NodeJS.ProcessEnv; home?: string; extra?: LocalSource[] }
export const engines = {
  codex: { name: 'Codex CLI', key: 'CODEX_API_KEY', model: 'OPENAI_MODEL', endpoint: 'OPENAI_BASE_URL' },
  claude: { name: 'Claude Code', key: 'ANTHROPIC_API_KEY', model: 'ANTHROPIC_MODEL', endpoint: 'ANTHROPIC_BASE_URL' },
  gemini: { name: 'Gemini CLI', key: 'GEMINI_API_KEY', model: 'GEMINI_MODEL', endpoint: 'GOOGLE_GEMINI_BASE_URL' },
  opencode: { name: 'OpenCode', key: 'OPENAI_API_KEY', model: 'OPENCODE_MODEL', endpoint: 'OPENAI_BASE_URL' },
} as const
export const runtimePath = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin'
const exec = promisify(execFile)
const digest = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')

// Only the selected login file is referenced. Never read or duplicate its contents.
export async function linkLogin(engine: Engine, file: string, home: string) {
  const dir = join(home, `.${engine}`)
  await mkdir(dir, { mode: 0o700 })
  await symlink(file, join(dir, basename(file)))
  return engine === 'codex' ? { CODEX_HOME: dir } : { CLAUDE_CONFIG_DIR: dir }
}

const macAdminGid = 80
function homebrewCodexPrefix(file: string, target: string) {
  if (process.platform !== 'darwin') return
  const prefix = dirname(dirname(file))
  if (prefix !== '/opt/homebrew' && prefix !== '/usr/local') return
  if (file !== `${prefix}/bin/codex` || !target.startsWith(`${prefix}/`)) return
  const relative = target.slice(prefix.length + 1)
  if (relative === 'lib/node_modules/@openai/codex/bin/codex.js') return prefix
  const cask = /^Caskroom\/codex\/\d+\.\d+\.\d+\/(.+)$/.exec(relative)?.[1]
  if (cask === 'bin/codex' || cask === 'codex-aarch64-apple-darwin' || cask === 'codex-x86_64-apple-darwin')
    return prefix
}

async function executable(file: string, name: Engine, explicit = false) {
  if (!isAbsolute(file)) return
  try {
    const path = await realpath(file)
    const prefix = name === 'codex' && homebrewCodexPrefix(file, path)
    if (
      !explicit &&
      !prefix &&
      basename(path) !== name &&
      basename(path) !== `${name}.js` &&
      !(name === 'gemini' && path.endsWith('/@google/gemini-cli/dist/index.js')) &&
      !(name === 'claude' && path.includes('/@anthropic-ai/claude-code/') && basename(path) === 'cli.js') &&
      !(name === 'claude' && path.includes('/claude/versions/') && /^\d+\.\d+\.\d+$/.test(basename(path)))
    )
      return
    const dirs = new Set([dirname(file), dirname(path)])
    if (prefix) {
      for (let dir = dirname(path); dir.startsWith(`${prefix}/`); dir = dirname(dir)) dirs.add(dir)
      dirs.add(prefix)
    }
    const uid = process.getuid?.()
    const stats = await lstat(path)
    if (!stats.isFile() || (stats.uid !== 0 && stats.uid !== uid) || stats.mode & 0o022) return
    for (const entry of dirs) {
      const st = await lstat(entry)
      if (!st.isDirectory() || (st.uid !== 0 && st.uid !== uid) || st.mode & 0o002) return
      if (st.mode & 0o020 && !(prefix && st.gid === macAdminGid)) return
    }
    await access(path, constants.X_OK)
    return path
  } catch {
    return
  }
}

async function defaults(name: Engine, options: DiscoveryOptions, env: NodeJS.ProcessEnv) {
  const home = options.home ?? env.HOME
  const dirs = options.directories ?? [
    ...(env.PATH ?? '').split(delimiter),
    ...runtimePath.split(delimiter),
    ...(home ? [join(home, '.local/bin'), join(home, '.opencode/bin'), join(home, '.npm-global/bin')] : []),
    ...(name === 'codex' && process.platform === 'darwin' ? ['/Applications/Codex.app/Contents/Resources'] : []),
  ]
  for (const directory of new Set(dirs.filter(isAbsolute))) {
    const binary = await executable(join(directory, name), name)
    if (!binary) continue
    return defaultSource(name, binary, options, env)
  }
}

function defaultSource(name: Engine, binary: string, options: DiscoveryOptions, env: NodeJS.ProcessEnv) {
  const home = options.home ?? env.HOME
  const spec = engines[name]
  const keyEnv = name === 'codex' && !env.CODEX_API_KEY && env.OPENAI_API_KEY ? 'OPENAI_API_KEY' : spec.key
  const configDir =
    (name === 'codex' ? env.CODEX_HOME : name === 'claude' ? env.CLAUDE_CONFIG_DIR : undefined) ??
    (home &&
      (name === 'opencode' ? join(env.XDG_CONFIG_HOME ?? join(home, '.config'), 'opencode') : join(home, `.${name}`)))
  const auth = env[keyEnv]?.trim() ? 'apiKey' : 'local'
  const source: LocalSource = {
    engine: name,
    binary,
    key: `${name}-default`,
    name: spec.name,
    auth,
    keyEnv,
    configDir,
    endpoint: env[spec.endpoint],
    model: env[spec.model],
  }
  return source
}

// The Desktop catalog pins the executable. Never run discovery probes on this path.
export async function inspectPinned(name: Engine, binary: string) {
  const env = process.env
  return inspect(defaultSource(name, binary, {}, env), env, true)
}

async function preference(
  source: LocalSource,
  env: NodeJS.ProcessEnv,
): Promise<{ model: unknown; provider?: CodexProvider }> {
  const { configDir, engine, model } = source
  if (!configDir) return { model }
  const parent = await lstat(configDir).catch((error) => {
    if (error.code !== 'ENOENT') throw new Unsupported('CONFIG_ACCESS')
  })
  if (!parent) return { model }
  if (!parent.isDirectory() || parent.uid !== process.getuid?.() || parent.mode & 0o022)
    throw new Unsupported('CONFIG_ACCESS')
  const file = join(
    configDir,
    engine === 'codex' ? 'config.toml' : engine === 'opencode' ? 'opencode.json' : 'settings.json',
  )
  const stat = await lstat(file).catch((error) => {
    if (error.code !== 'ENOENT') throw new Unsupported('CONFIG_ACCESS')
  })
  if (!stat) return { model }
  if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || stat.mode & 0o022 || stat.size > 262144)
    throw new Unsupported('CONFIG_ACCESS')
  const text = await readFile(file, 'utf8').catch(() => {
    throw new Unsupported('CONFIG_ACCESS')
  })
  // Never copy the user configuration into the child.
  if (engine === 'codex') {
    const config = parseToml(text, { unsafeKeyBehaviour: 'throw', maxDepth: 64 })
    if (config.profile !== undefined) throw new Unsupported('NAMED_PROFILE')
    if (config.openai_base_url !== undefined) throw new Unsupported('CUSTOM_ENDPOINT')
    const providers = config.model_providers
    if (providers !== undefined && (typeof providers !== 'object' || Array.isArray(providers) || 'openai' in providers))
      throw new Unsupported('CUSTOM_PROVIDER')
    const id = config.model_provider
    const preferred = model ?? config.model
    if (id === undefined || id === 'openai') return { model: preferred }
    if (typeof id !== 'string' || !providers || !Object.hasOwn(providers, id)) throw new Unsupported('CUSTOM_PROVIDER')
    const parsed = selectedProvider.safeParse({ id, settings: Reflect.get(providers, id) })
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      if (issue?.path[1] === 'base_url') throw new Unsupported('CUSTOM_ENDPOINT')
      if (issue?.path[1] === 'env_key' || issue?.path[1] === 'env_http_headers') throw new Unsupported('PROVIDER_AUTH')
      throw new Unsupported('CUSTOM_PROVIDER')
    }
    if (parsed.data.settings.env_key && parsed.data.settings.experimental_bearer_token)
      throw new Unsupported('PROVIDER_AUTH')
    if (source.endpoint && source.endpoint !== parsed.data.settings.base_url) throw new Unsupported('CUSTOM_ENDPOINT')
    return { model: preferred, provider: bindProvider(parsed.data, env) }
  }
  const config = JSON.parse(text)
  if (config.provider || config.env?.ANTHROPIC_BASE_URL || config.env?.GOOGLE_GEMINI_BASE_URL)
    throw new Unsupported('CUSTOM_PROVIDER')
  return { model: model ?? (engine === 'gemini' ? config.model?.name : config.model) }
}

async function login(source: LocalSource, home: string | undefined, env: NodeJS.ProcessEnv) {
  const { engine, configDir, binary } = source
  if (engine !== 'codex' && engine !== 'claude') return { status: 'unknown' } as const
  if (!configDir) return { status: 'login' } as const
  const file = join(configDir, engine === 'codex' ? 'auth.json' : '.credentials.json')
  const st = await lstat(file).catch((error) => {
    if (error.code !== 'ENOENT') throw new Unsupported('AUTH_ACCESS')
  })
  if (!st) return { status: engine === 'claude' ? 'unknown' : 'login' } as const
  if (!st.isFile() || st.uid !== process.getuid?.() || st.mode & 0o077 || st.nlink !== 1)
    throw new Unsupported('AUTH_ACCESS')
  const authFile = await realpath(file)
  if (!home) return { status: 'ready', authFile, identity: digest(authFile, st.dev, st.ino, st.ctimeMs) } as const
  const link = await linkLogin(engine, authFile, home)
  // A login probe must never load provider commands or private headers.
  try {
    const result = await exec(binary, engine === 'codex' ? ['login', 'status'] : ['auth', 'status'], {
      env: { ...env, ...link },
      cwd: home,
      timeout: 4000,
      maxBuffer: 16384,
      killSignal: 'SIGKILL',
    })
    if (engine === 'claude' && JSON.parse(result.stdout).loggedIn !== true) return { status: 'unknown' } as const
    return { status: 'ready', authFile, identity: digest(authFile, st.dev, st.ino, st.ctimeMs) } as const
  } catch (error) {
    return { status: (error as { code?: number }).code === 1 ? 'login' : 'unknown' } as const
  }
}

async function inspect(source: LocalSource, env: NodeJS.ProcessEnv, pinned = false) {
  const { binary, key, name, engine, auth, endpoint, configDir } = source
  let keyEnv = source.keyEnv ?? engines[engine].key
  let provider: CodexProvider | undefined
  const home = pinned ? undefined : await mkdtemp(join(tmpdir(), 'koi-detect-'))
  const clean = { PATH: runtimePath, HOME: home, TMPDIR: home, LANG: 'C', NO_COLOR: '1' }
  const metadata: z.infer<typeof localProfile> = {
    key,
    name,
    engine,
    auth,
    status: 'unsupported',
    fingerprint: digest(engine, binary, configDir, auth, endpoint),
  }
  let authFile: string | undefined, account: string | undefined
  try {
    const binaryStat = await lstat(binary)
    if (home) {
      const { stdout, stderr } = await exec(binary, ['--version'], {
        cwd: home,
        env: clean,
        timeout: 4000,
        killSignal: 'SIGKILL',
        maxBuffer: 4096,
      })
      const version = /\b(\d{1,5}\.\d{1,5}\.\d{1,5})\b/.exec(stdout + ' ' + stderr)?.[1]
      if (!version) throw new Unsupported('VERSION_CHECK')
      metadata.version = version
    }
    const parsed = localSource.safeParse(source)
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path[0]
      if (field === 'model') throw new Unsupported('MODEL_INVALID')
      if (field === 'endpoint') throw new Unsupported('CUSTOM_ENDPOINT')
      throw new Unsupported('CONFIG_INVALID')
    }
    if (pinned && endpoint) throw new Unsupported('CUSTOM_ENDPOINT')
    const preferences = await preference(source, env)
    provider = preferences.provider
    if (provider) {
      if (pinned) {
        const { settings, bindings } = provider
        // Never allow provider commands or unrelated service environment variables.
        const refs = [settings.env_key, ...Object.values(settings.env_http_headers ?? {})]
        if (refs.some((ref) => ref && !/^(?:CODEX|OPENAI)_[A-Z0-9_]*(?:KEY|TOKEN)$/.test(ref)))
          throw new Unsupported('PROVIDER_AUTH')
        if (settings.auth !== undefined) throw new Unsupported('PROVIDER_AUTH')
        if (Object.values(bindings).some((v) => !v)) throw new Unsupported('PROVIDER_AUTH')
      }
      const credential = provider.settings.env_key
      if (credential) {
        if (key !== 'codex-default' && key !== 'codex-local' && (auth !== 'apiKey' || keyEnv !== credential))
          throw new Unsupported('PROVIDER_AUTH')
        keyEnv = credential
        metadata.auth = 'apiKey'
      }
      if (provider.native) metadata.auth = provider.settings.experimental_bearer_token ? 'apiKey' : 'local'
      metadata.fingerprint = digest(metadata.fingerprint, provider.identity)
      if (provider.settings.env_http_headers) metadata.fingerprint = digest(metadata.fingerprint, provider.bindings)
    }
    if (preferences.model !== undefined) {
      const parsedModel = modelName.safeParse(preferences.model)
      if (!parsedModel.success) throw new Unsupported('MODEL_INVALID')
      const model = parsedModel.data
      if (
        !publicValue(model) ||
        model === env[keyEnv] ||
        provider?.secrets.includes(model) ||
        (engine === 'opencode' && model.includes('/') && !model.startsWith('openai/'))
      )
        throw new Unsupported('MODEL_INVALID')
      metadata.model = model
    }
    if (!provider && endpoint && (auth === 'local' || engine === 'opencode')) throw new Unsupported('CUSTOM_ENDPOINT')
    if (provider?.native) {
      // A native provider may be anonymous or supply its own credentials at execution time.
      account = provider.settings.experimental_bearer_token
        ? digest(provider.settings.experimental_bearer_token)
        : digest(provider.identity, provider.bindings)
      metadata.status = 'ready'
    } else if (metadata.auth === 'apiKey') {
      const value = env[keyEnv]?.trim()
      metadata.status = value ? 'ready' : 'login'
      if (value) account = digest(value)
    } else {
      const result = await login(source, home, clean)
      metadata.status = result.status
      if ('authFile' in result) {
        authFile = result.authFile
        account = result.identity
      }
    }
    metadata.fingerprint = digest(
      metadata.fingerprint,
      binaryStat.dev,
      binaryStat.ino,
      binaryStat.ctimeMs,
      metadata.version,
      keyEnv,
      account,
    )
  } catch (error) {
    metadata.status = 'unsupported'
    if (error instanceof Unsupported) metadata.reason = error.reason
    else if (error instanceof TomlError || error instanceof SyntaxError) metadata.reason = 'CONFIG_INVALID'
    else metadata.reason = metadata.version ? 'PROBE_FAILED' : 'VERSION_CHECK'
  } finally {
    if (home) await rm(home, { recursive: true, force: true })
  }
  return { metadata, binary, keyEnv, authFile, account, endpoint, provider }
}

async function inventory(options: DiscoveryOptions, only?: string) {
  const env = options.env ?? process.env
  const extra = z
    .array(localSource)
    .max(96)
    .parse(options.extra ?? [])
  if (
    new Set(extra.map((x) => x.key)).size !== extra.length ||
    extra.some((x) => engine.options.some((e) => x.key === `${e}-default` || x.key === `${e}-local`))
  )
    throw Error('DUPLICATE_PROFILE')
  const sources: LocalSource[] = []
  for (const name of engine.options) {
    if (only && only !== `${name}-default` && only !== `${name}-local`) continue
    const source = await defaults(name, options, env)
    if (!source) continue
    if (
      source.auth === 'apiKey' &&
      source.configDir &&
      (name === 'codex' || name === 'claude') &&
      (!only || only === `${name}-local`)
    ) {
      const file = join(source.configDir, name === 'codex' ? 'auth.json' : '.credentials.json')
      if (await lstat(file).catch(() => undefined))
        sources.push({ ...source, auth: 'local', key: `${name}-local`, name: `${source.name} (local)` })
    }
    if (!only || only === source.key) sources.push(source)
  }
  for (const source of extra) {
    if (only && only !== source.key) continue
    const binary = await executable(source.binary, source.engine, true)
    if (binary) sources.push({ ...source, binary })
  }
  if (sources.length > 100) throw Error('TOO_MANY_PROFILES')
  const results = []
  for (const source of sources) {
    const result = await inspect(source, env)
    if (source.key === 'codex-local' && (result.provider?.native || result.provider?.settings.env_key)) continue
    results.push(result)
  }
  return results
}
export async function scanProfiles(options: DiscoveryOptions = {}) {
  return (await inventory(options)).map((x) => x.metadata)
}
export async function resolveProfile(
  selection: { profile: string; engine: string; fingerprint: string },
  options: DiscoveryOptions = {},
) {
  const [result] = await inventory(options, selection.profile)
  if (
    !result ||
    result.metadata.key !== selection.profile ||
    result.metadata.engine !== selection.engine ||
    result.metadata.status !== 'ready' ||
    result.metadata.fingerprint !== selection.fingerprint ||
    !result.account
  )
    throw Error('PROFILE_CHANGED')
  return { ...result, account: result.account }
}
