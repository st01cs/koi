import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  constants,
  lstatSync,
  mkdtempSync,
  openSync,
  closeSync,
  readFileSync,
  realpathSync,
  rmSync,
  fstatSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { worktree } from './workspace-git.ts'

export type Selection = { path: string; version: 'index' | 'working' }
type Tree = Awaited<ReturnType<typeof worktree>>
const limit = 16 * 1024 * 1024
function check(ok: unknown): asserts ok {
  if (!ok) throw Error('UNSAFE_SNAPSHOT')
}
function git(cwd: string, args: string[], input?: Buffer) {
  const result = spawnSync(
    '/usr/bin/git',
    ['--literal-pathspecs', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
    {
      cwd,
      input,
      timeout: 15000,
      maxBuffer: limit,
      env: {
        PATH: '/usr/bin:/bin',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_OPTIONAL_LOCKS: '0',
        GIT_ALLOW_PROTOCOL: '',
        GIT_NO_REPLACE_OBJECTS: '1',
      },
    },
  )
  check(result.status === 0)
  return result.stdout
}
function text(cwd: string, ...args: string[]) {
  const bytes = git(cwd, args)
  check(Buffer.from(bytes.toString()).equals(bytes))
  return bytes.toString().replace(/\n$/, '')
}
function safe(path: string) {
  check(
    typeof path === 'string' &&
      path
        .split('/')
        .every(
          (p) =>
            /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u.test(p) &&
            !/[. ]$/.test(p) &&
            !/^(node_modules|vendor|target|build|dist|out|coverage|cache|__pycache__|id_rsa|id_ed25519|AGENTS.md)$|secret|credential|password|token|\.(env|key|pem|p12|pfx|keystore|kdbx)$/i.test(
              p,
            ),
        ),
  )
}
function working(root: string, path: string) {
  let file = root
  try {
    for (const part of path.split('/')) {
      file = join(file, part)
      const st = lstatSync(file)
      if (file !== join(root, path)) check(st.isDirectory())
      else check(st.isFile())
    }
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const st = fstatSync(fd)
      check(
        st.isFile() &&
          st.size <= limit &&
          st.nlink === 1 &&
          st.uid === process.getuid?.() &&
          realpathSync(file) === file,
      )
      return { mode: st.mode & 0o111 ? '100755' : '100644', data: readFileSync(fd) }
    } finally {
      closeSync(fd)
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
    throw Error('UNSAFE_SNAPSHOT')
  }
}
function blob(root: string, path: string, base?: string) {
  const entry = text(root, ...(base ? ['ls-tree', '-z', base, '--', path] : ['ls-files', '--stage', '-z', '--', path]))
  if (!entry) return
  const match = /^(100644|100755) (?:blob )?([a-f0-9]+)(?: 0)?\t([^\0]+)\0$/.exec(entry)
  check(match && match[3] === path)
  return { mode: match[1]!, data: git(root, ['cat-file', 'blob', match[2]!]) }
}
function review(source: string, base: string, selection: Selection[]) {
  check(selection.length <= 500 && new Set(selection.map((s) => s.path.toLowerCase())).size === selection.length)
  const scratch = mkdtempSync(join(tmpdir(), 'koi-diff-'))
  try {
    git(scratch, ['init', '-q'])
    let bytes = 0
    function put(path: string, file: ReturnType<typeof blob>) {
      if (!file) {
        git(scratch, ['update-index', '--force-remove', '--', path])
        return
      }
      bytes += file.data.length
      check(
        bytes <= limit &&
          !/BEGIN [^\n]*PRIVATE KEY|(?:password|passwd|secret|token|api[_-]?key|authorization)["']?\s*[:=]|Bearer\s+\S+|(?:ghp_|github_pat_|sk-|AKIA)[\w-]{12,}|:\/\/[^/\s]+:[^/\s]+@/i.test(
            file.data.toString(),
          ),
      )
      const hash = git(scratch, ['hash-object', '-w', '--stdin'], file.data).toString().trim()
      git(scratch, ['update-index', '--add', '--cacheinfo', file.mode, hash, path])
    }
    let retained = 0
    const files = selection
      .slice()
      .sort((a, b) => (a.path < b.path ? -1 : 1))
      .map(({ path, version }) => {
        safe(path)
        check(version === 'index' || version === 'working')
        const before = blob(source, path, base),
          index = blob(source, path)
        const after = version === 'index' ? index : working(source, path)
        retained += after?.data.length ?? 0
        check(retained <= limit)
        if (!index && after)
          check(text(source, 'ls-files', '--others', '--exclude-standard', '-z', '--', path) === path + '\0')
        check(before || after)
        if (before) put(path, before)
        return { path, version, change: !before ? 'added' : !after ? 'deleted' : 'modified', after }
      })
    const start = text(scratch, 'write-tree')
    for (const file of files) put(file.path, file.after)
    const diff = ['diff', '--cached', '--no-renames', '--no-ext-diff', '--no-textconv']
    const stats = text(scratch, ...diff, '--numstat', '-z', start).split('\0')
    const summary = files.map(({ path, version, change }) => {
      const counts = stats.find((line) => line.endsWith('\t' + path))?.split('\t')
      check(counts)
      return {
        path,
        version,
        change,
        binary: counts[0] === '-',
        added: Number(counts[0]) || 0,
        removed: Number(counts[1]) || 0,
      }
    })
    const patch = git(scratch, [...diff, '--binary', '--full-index', start])
    const digest = createHash('sha256')
      .update(JSON.stringify([source, base, summary]))
      .update(patch)
      .digest('hex')
    return { source, base, files: summary, patch, digest, createdAt: new Date().toISOString(), version: 1 }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
export function previewSnapshot(repository: string, selection: Selection[]) {
  const source = realpathSync(repository)
  check(text(source, 'rev-parse', '--show-toplevel') === source && selection.length)
  return review(source, text(source, 'rev-parse', 'HEAD'), selection)
}
type Preview = ReturnType<typeof previewSnapshot>
export async function createSnapshotTree(preview: Preview, root: string, runId: string, confirmedDigest: string) {
  const current = previewSnapshot(preview.source, preview.files)
  check(current.digest === confirmedDigest && preview.digest === confirmedDigest)
  const tree = await worktree(current.source, root, runId, current.base)
  try {
    git(tree.cwd, ['apply', '--whitespace=nowarn', '-'], current.patch)
    check(worktreeDiff(tree).patch.equals(current.patch))
    return tree
  } catch {
    rmSync(tree.directory, { recursive: true, force: true })
    throw Error('UNSAFE_SNAPSHOT')
  }
}
function verify(tree: Tree) {
  check(
    realpathSync(tree.directory) === tree.directory &&
      tree.cwd === join(tree.directory, 'work') &&
      realpathSync(tree.cwd) === tree.cwd &&
      /^[a-f0-9]{40,64}$/.test(tree.base),
  )
  check(
    text(tree.cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir') === join(tree.directory, 'base.git') &&
      text(tree.cwd, 'symbolic-ref', '--short', 'HEAD') === tree.branch,
  )
}
export function worktreeDiff(tree: Tree) {
  verify(tree)
  const paths = new Set<string>()
  for (const args of [
    ['diff', '--no-ext-diff', '--no-textconv', '--name-only', '--no-renames', '-z', tree.base, '--'],
    ['ls-files', '--others', '--exclude-standard', '-z'],
  ]) {
    for (const path of text(tree.cwd, ...args).split('\0')) if (path) paths.add(path)
  }
  return review(
    tree.cwd,
    tree.base,
    [...paths].sort().map((path) => ({ path, version: 'working' })),
  )
}
export type Handoff =
  { state: 'received'; digest: string; receipt: string } | { state: 'failed' | 'pending'; digest: string }
export async function handoff(
  tree: Tree,
  approvedDigest: string,
  deliver: (diff: Omit<Preview, 'source'>) => Promise<{ digest: string; receipt: string }>,
): Promise<Handoff> {
  const diff = worktreeDiff(tree)
  check(diff.digest === approvedDigest && diff.files.length)
  try {
    const { source: _local, ...payload } = diff
    const result = await deliver(payload)
    check(result.digest === approvedDigest && typeof result.receipt === 'string' && result.receipt.trim())
    return { state: 'received', digest: approvedDigest, receipt: result.receipt }
  } catch {
    return { state: 'failed', digest: approvedDigest }
  }
}
export type CleanupState = {
  outcome: 'success' | 'failed' | 'cancelled' | 'interrupted'
  finishedAt: number
  active: boolean
  pinned: boolean
  referenced: boolean
  handoff: Handoff | null
}
export function cleanupEligibility(root: string, tree: Tree, state: CleanupState, now = Date.now()) {
  try {
    const success = state.outcome === 'success'
    check(success || ['failed', 'cancelled', 'interrupted'].includes(state.outcome))
    const expiresAt = state.finishedAt + (success ? 1 : 7) * 86400000
    check(
      Number.isFinite(state.finishedAt) &&
        state.finishedAt >= 0 &&
        Number.isFinite(now) &&
        now >= expiresAt &&
        state.active === false &&
        state.pinned === false &&
        state.referenced === false,
    )
    const id = tree.branch.slice('runner/'.length)
    check(
      /^runner\/[a-f0-9-]{36}$/.test(tree.branch) &&
        tree.directory.startsWith(join(realpathSync(root), id + '-')) &&
        /^[a-zA-Z0-9]{6}$/.test(tree.directory.slice(join(realpathSync(root), id + '-').length)),
    )
    const diff = worktreeDiff(tree)
    // A clean status can hide assume-unchanged or sparse index entries.
    check(
      text(tree.cwd, 'ls-files', '-v', '-z')
        .split('\0')
        .every((entry) => !entry || entry.startsWith('H ')),
    )
    check(
      text(tree.cwd, 'worktree', 'list', '--porcelain')
        .split('\n')
        .filter((line) => line.startsWith('worktree ')).length === 2,
    )
    if (!diff.files.length) check(text(tree.cwd, 'rev-parse', 'HEAD') === tree.base)
    check(
      !text(tree.cwd, 'status', '--porcelain', '--ignored', '--untracked-files=all') &&
        !text(tree.cwd, 'stash', 'list') &&
        text(tree.cwd, 'for-each-ref', '--format=%(refname)', 'refs/heads/runner') === `refs/heads/${tree.branch}`,
    )
    if (diff.files.length || state.handoff !== null)
      check(state.handoff?.state === 'received' && state.handoff.digest === diff.digest && state.handoff.receipt.trim())
    return true
  } catch {
    return false
  }
}
