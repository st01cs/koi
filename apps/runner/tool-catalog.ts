import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, lstat, mkdtemp, open, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path'
import { engine } from '../../packages/operations/onboarding.ts'
import { type Engine, runtimePath } from './discovery.ts'

export type ToolPin = Readonly<{ name: string; path: string; fingerprint: string }>

function searchDirectories() {
  const { PATH, HOME } = process.env
  return [
    ...(PATH ?? '').split(delimiter),
    ...runtimePath.split(delimiter),
    ...(HOME ? ['.local/bin', '.opencode/bin', '.npm-global/bin', '.bun/bin'].map((dir) => join(HOME, dir)) : []),
    ...(process.platform === 'darwin' ? ['/Applications/Codex.app/Contents/Resources'] : []),
  ]
}

function trusted(entry: { uid: number; mode: number }) {
  return (entry.uid === 0 || entry.uid === process.getuid?.()) && !(entry.mode & 0o022)
}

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
async function inspect(name: Engine, path: string) {
  try {
    const binary = await realpath(path)
    if (!recognizedTarget(name, binary)) return
    for (const dir of new Set([dirname(path), dirname(binary)])) {
      const entry = await stat(dir)
      const brew =
        process.platform === 'darwin' &&
        entry.gid === 80 &&
        ['/opt/homebrew/', '/usr/local/'].some((prefix) => dir.startsWith(prefix) && binary.startsWith(prefix))
      if (!entry.isDirectory() || !trusted({ uid: entry.uid, mode: brew ? entry.mode & ~0o020 : entry.mode })) return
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
      for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk)
      const after = await stat(path, { bigint: true })
      if (
        after.dev !== before.dev ||
        after.ino !== before.ino ||
        after.ctimeNs !== before.ctimeNs ||
        (await realpath(path)) !== binary
      )
        return
      return { identity, binary, pin: { name, path, fingerprint: hash.digest('hex') } }
    } finally {
      await file.close()
    }
  } catch {
    // Missing, inaccessible or changing candidates are not usable installations.
    return undefined
  }
}

// Inventory only. Never invoke a candidate, even for --version.
export async function scanTools(locations: readonly string[] = searchDirectories()): Promise<ToolPin[]> {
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
      tools.push(result.pin)
    }
  }
  return tools
}

export async function revalidateTool({ name, path, fingerprint }: ToolPin) {
  const parsed = engine.safeParse(name)
  if (parsed.success && isAbsolute(path) && basename(path) === name) {
    const current = await inspect(parsed.data, path)
    if (current && current.pin.fingerprint === fingerprint) return current.binary
  }
  throw Error('TOOL_CHANGED')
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
