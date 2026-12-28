import { readdirSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { runtimePath } from './discovery.ts'

function installations(root: string, bin: string) {
  if (!isAbsolute(root)) return []
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => join(root, entry.name, bin))
      .sort()
  } catch {
    return []
  }
}

export function searchDirectories() {
  const { PATH, HOME, NVM_DIR, FNM_DIR, VOLTA_HOME, MISE_DATA_DIR, ASDF_DATA_DIR, XDG_DATA_HOME } = process.env
  const dirs = [...(PATH ?? '').split(delimiter), ...runtimePath.split(delimiter)]
  if (process.platform === 'darwin') dirs.push('/Applications/Codex.app/Contents/Resources')
  if (HOME && isAbsolute(HOME)) {
    const data = XDG_DATA_HOME || join(HOME, '.local/share')
    const volta = VOLTA_HOME || join(HOME, '.volta')
    const mise = MISE_DATA_DIR || join(data, 'mise')
    const asdf = ASDF_DATA_DIR || join(HOME, '.asdf')
    dirs.push(
      ...['.local/bin', '.opencode/bin', '.npm-global/bin', '.bun/bin'].map((dir) => join(HOME, dir)),
      ...installations(join(NVM_DIR || join(HOME, '.nvm'), 'versions/node'), 'bin'),
      join(volta, 'bin'),
      ...installations(join(volta, 'tools/image/node'), 'bin'),
      join(mise, 'shims'),
      ...installations(join(mise, 'installs/node'), 'bin'),
      join(asdf, 'shims'),
      ...installations(join(asdf, 'installs/nodejs'), 'bin'),
    )
    for (const root of FNM_DIR
      ? [FNM_DIR]
      : [join(data, 'fnm'), join(HOME, '.fnm'), join(HOME, 'Library/Application Support/fnm')]) {
      dirs.push(...installations(join(root, 'node-versions'), 'installation/bin'))
    }
  }
  return [...new Set(dirs.filter(isAbsolute))]
}

// A script named node would delegate to another, unpinned interpreter.
export function nativeRuntime(header: string) {
  const magic = Buffer.from(header.slice(0, 4), 'latin1').toString('hex')
  if (process.platform === 'darwin') return ['cffaedfe', 'feedfacf', 'cafebabe', 'cafebabf'].includes(magic)
  return process.platform === 'linux' && magic === '7f454c46'
}

export function nodeCandidates(directory: string) {
  return [
    ...new Set([directory, ...runtimePath.split(delimiter)].map((dir) => join(dir, 'node')).concat(process.execPath)),
  ]
}

export function trustedDirectory(dir: string, binary: string, entry: { gid: number; mode: number; uid: number }) {
  const brew =
    process.platform === 'darwin' &&
    entry.gid === 80 &&
    ['/opt/homebrew/', '/usr/local/'].some((prefix) => dir.startsWith(prefix) && binary.startsWith(prefix))
  return trusted({ uid: entry.uid, mode: brew ? entry.mode & ~0o020 : entry.mode })
}

export function trusted(entry: { uid: number; mode: number }) {
  return (entry.uid === 0 || entry.uid === process.getuid?.()) && !(entry.mode & 0o022)
}
