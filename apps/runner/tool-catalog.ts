import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, lstat, mkdtemp, open, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { engine } from '../../packages/operations/onboarding.ts'
import { type Engine, runtimePath } from './discovery.ts'
import { nativeRuntime, nodeCandidates, searchDirectories, trusted, trustedDirectory } from './tool-platform.ts'

export { searchDirectories }

export type ToolPin = Readonly<{
  name: string
  path: string
  fingerprint: string
  runtime?: string
  runtimeFingerprint?: string
  problem?: 'missingRuntime' | 'unsupportedRuntime'
}>

function recognizedTarget(name: Engine, binary: string) {
  const file = basename(binary)
  if (file === name || file === `${name}.js`) return true
  switch (name) {
    case 'codex':
      return /^codex-(aarch64|x86_64)-(apple-darwin|unknown-linux-musl)$/.test(file)
    case 'claude':
      return binary.endsWith('/@anthropic-ai/claude-code/cli.js') || /\/claude\/versions\/\d+\.\d+\.\d+$/.test(binary)
    case 'gemini':
      return binary.endsWith('/@google/gemini-cli/dist/index.js')
    case 'opencode':
      return false
  }
}

// Keep the entry path as well as the resolved identity. A broken or redirected
// link must invalidate the selection even when the previous target still exists.
async function inspect(name: Engine | 'node', path: string) {
  try {
    const binary = await realpath(path)
    if (name === 'node') {
      if (path !== process.execPath && (basename(path) !== 'node' || basename(binary) !== 'node')) return
    } else if (!recognizedTarget(name, binary)) return
    for (const dir of new Set([dirname(path), dirname(binary)])) {
      const entry = await stat(dir)
      if (!entry.isDirectory() || !trustedDirectory(dir, binary, entry)) return
    }
    const entry = await lstat(binary)
    if (!entry.isFile() || !trusted(entry) || !entry.size || entry.mode & 0o6000) return
    await access(binary, constants.X_OK)
    const file = await open(binary, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const before = await file.stat({ bigint: true })
      if (
        !before.isFile() ||
        Number(before.ino) !== entry.ino ||
        Number(before.dev) !== entry.dev ||
        Number(before.mode) !== entry.mode ||
        Number(before.uid) !== entry.uid
      )
        return
      const identity = `${before.dev}:${before.ino}`
      const hash = createHash('sha256').update(JSON.stringify([name, path, binary, identity, String(before.ctimeNs)]))
      let header = ''
      for await (const chunk of file.createReadStream({ autoClose: false })) {
        if (header.length < 512) header += chunk.subarray(0, 512 - header.length).toString('latin1')
        hash.update(chunk)
      }
      const after = await stat(path, { bigint: true })
      if (
        after.dev !== before.dev ||
        after.ino !== before.ino ||
        after.ctimeNs !== before.ctimeNs ||
        (await realpath(path)) !== binary
      )
        return
      return { identity, binary, header, pin: { name, path, fingerprint: hash.digest('hex') } }
    } finally {
      await file.close()
    }
  } catch {
    // Missing, inaccessible or changing candidates are not usable installations.
    return undefined
  }
}

function interpreter(header: string) {
  if (!header.startsWith('#!')) return
  const line = header.slice(2).split('\n', 1)[0]!.trim()
  if (/^\/(?:usr\/)?bin\/env[ \t]+node$/.test(line)) return 'node'
  if (/^\/[^\s]+\/node$/.test(line)) return line
  if (/(?:^|[\s/])node(?:js)?(?:\s|$)/.test(line)) return 'unsupported'
}

function bind(pin: ToolPin, runtime: string, runtimeFingerprint: string): ToolPin {
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([pin.fingerprint, runtime, runtimeFingerprint]))
    .digest('hex')
  return { ...pin, runtime, runtimeFingerprint, fingerprint }
}

async function selectRuntime(pin: ToolPin, header: string, override: string | undefined): Promise<ToolPin> {
  const kind = interpreter(header)
  if (!kind) return pin
  if (kind === 'unsupported') return { ...pin, problem: 'unsupportedRuntime' }
  const explicit = override ?? (kind === 'node' ? undefined : kind)
  if (explicit !== undefined && (!isAbsolute(explicit) || basename(explicit) !== 'node'))
    return { ...pin, problem: 'unsupportedRuntime' }
  for (const path of explicit ? [explicit] : nodeCandidates(dirname(pin.path))) {
    const node = await inspect('node', path)
    if (!node) continue
    if (nativeRuntime(node.header)) return bind(pin, path, node.pin.fingerprint)
    if (explicit) return { ...pin, problem: 'unsupportedRuntime' }
  }
  return { ...pin, problem: 'missingRuntime' }
}

// Inventory only. Never invoke a candidate, even for --version.
export async function scanTools(
  locations: readonly string[] = searchDirectories(),
  overrides?: ReadonlyMap<string, string>,
): Promise<ToolPin[]> {
  const tools: ToolPin[] = []
  const seen = new Set<string>()
  for (const location of new Set(locations.filter(isAbsolute))) {
    const directory = await stat(location).then(
      (s) => s.isDirectory(),
      () => false,
    )
    for (const name of engine.options) {
      if (!directory && basename(location) !== name) continue
      const result = await inspect(name, directory ? join(location, name) : location)
      if (!result || seen.has(result.identity)) continue
      seen.add(result.identity)
      tools.push(await selectRuntime(result.pin, result.header, overrides?.get(result.pin.path)))
    }
  }
  return tools
}

export async function resolvePinned(pin: ToolPin) {
  const { name, path, fingerprint, runtime, runtimeFingerprint } = pin
  const parsed = engine.safeParse(name)
  if (pin.problem || !parsed.success || !isAbsolute(path) || basename(path) !== name) throw Error('TOOL_CHANGED')
  const current = await inspect(parsed.data, path)
  if (!current) throw Error('TOOL_CHANGED')
  const kind = interpreter(current.header)
  if (!kind) {
    if (runtime !== undefined || runtimeFingerprint !== undefined || current.pin.fingerprint !== fingerprint)
      throw Error('TOOL_CHANGED')
    return { binary: current.binary, runtime: undefined }
  }
  if (kind === 'unsupported' || !runtime || !isAbsolute(runtime)) throw Error('TOOL_CHANGED')
  const node = await inspect('node', runtime)
  if (
    !node ||
    !nativeRuntime(node.header) ||
    node.pin.fingerprint !== runtimeFingerprint ||
    bind(current.pin, runtime, runtimeFingerprint).fingerprint !== fingerprint
  )
    throw Error('TOOL_CHANGED')
  return { binary: current.binary, runtime: node.binary }
}

export async function revalidateTool(pin: ToolPin) {
  return (await resolvePinned(pin)).binary
}

export async function revalidateRuntime(pin: ToolPin): Promise<string | undefined> {
  return (await resolvePinned(pin)).runtime
}

// One disposable configuration per use. Pass env as a replacement, not an
// overlay. Execution still requires separate authorization and OS sandboxing.
export async function withToolConfiguration<T>(
  pin: ToolPin,
  use: (binary: string, env: NodeJS.ProcessEnv) => Promise<T>,
) {
  const home = await mkdtemp(join(tmpdir(), 'koi-tool-'))
  try {
    const env = {
      PATH: runtimePath,
      HOME: home,
      TMPDIR: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      XDG_DATA_HOME: join(home, '.local/share'),
      XDG_CACHE_HOME: join(home, '.cache'),
      XDG_STATE_HOME: join(home, '.local/state'),
      CODEX_HOME: join(home, '.codex'),
      CLAUDE_CONFIG_DIR: join(home, '.claude'),
      GEMINI_CLI_HOME: home,
      OPENCODE_DISABLE_PROJECT_CONFIG: 'true',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
    }
    return await use(await revalidateTool(pin), env)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}
