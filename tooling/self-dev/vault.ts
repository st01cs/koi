import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'

type Baseline = { repo: string; base: string; vault: string }
export type Save = Baseline & { tree: string; paths: string[]; source: string }
export type Restore = Baseline & { digest: string; destination: string }

const limit = 16 * 1024 * 1024
const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')
const fingerprint = z.string().regex(/^[0-9a-f]{64}$/)
const commit = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
const run = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/)
const entry = z.discriminatedUnion('change', [
  z.object({ path: z.string(), change: z.literal('deleted') }),
  z.object({
    path: z.string(),
    change: z.enum(['added', 'modified']),
    mode: z.enum(['100644', '100755']),
    bytes: z.int().nonnegative(),
    sha256: fingerprint,
  }),
])
const artifact = z.strictObject({
  version: z.literal(1),
  repository: fingerprint,
  base: commit,
  source: run,
  files: z.array(entry).min(1),
  patch: z.base64(),
})
type Entry = z.infer<typeof entry>
type Artifact = z.infer<typeof artifact>

function check(ok: unknown, reason = 'UNSAFE_VAULT'): asserts ok {
  if (!ok) throw Error(reason)
}

function missing(path: string) {
  try {
    lstatSync(path)
    return false
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return true
    throw error
  }
}

function directory(path: string) {
  check(typeof path === 'string' && path.length > 0 && !path.includes('\0'))
  const absolute = resolve(path)
  for (let dir = absolute; dir !== dirname(dir); dir = dirname(dir)) {
    if (process.platform === 'darwin' && ['/var', '/tmp'].includes(dir)) break
    check(lstatSync(dir).isDirectory(), 'UNSAFE_DIRECTORY')
  }
  return realpathSync(absolute)
}

function target(path: string) {
  check(typeof path === 'string' && path.length > 0 && !path.includes('\0'))
  const full = resolve(path)
  check(full !== dirname(full))
  return join(directory(dirname(full)), basename(full))
}

function disjoint(a: string, b: string) {
  check(a !== b && !a.startsWith(b + sep) && !b.startsWith(a + sep), 'OVERLAPPING_PATHS')
}

function localVault(path: string) {
  const stat = lstatSync(path)
  check(stat.isDirectory() && stat.uid === process.getuid?.() && !(stat.mode & 0o022))
}

function regular(path: string, max: number) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const st = fstatSync(fd)
    check(st.isFile() && st.nlink === 1 && st.uid === process.getuid?.() && st.size <= max)
    const data = readFileSync(fd)
    check(data.length === st.size && fstatSync(fd).ctimeMs === st.ctimeMs, 'FILE_CHANGED')
    return { data, mode: st.mode & 0o111 ? ('100755' as const) : ('100644' as const) }
  } finally {
    closeSync(fd)
  }
}

function validate(path: string) {
  for (const part of path.split('/')) {
    check(/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u.test(part) && !/[. ]$/.test(part))
    check(
      !/^(node_modules|vendor|target|build|dist|out|coverage|cache|__pycache__|id_rsa|id_ed25519|agents\.md)$|secret|credential|password|token|private[_-]?key|\.(env|key|pem|p12|pfx|keystore|kdbx)$/i.test(
        part,
      ),
      'SENSITIVE_PATH',
    )
  }
}
function inspect(data: Buffer) {
  check(
    !/BEGIN [^\n]*PRIVATE KEY|(?:password|passwd|secret|token|api[_-]?key|authorization|credential)["']?\s*[:=]|Bearer\s+\S+|(?:ghp_|github_pat_|sk-|AKIA)[\w-]{12,}|:\/\/[^/\s]+:[^/\s]+@/i.test(
      data.toString(),
    ),
    'SENSITIVE_CONTENT',
  )
}

function git(cwd: string, args: string[], input?: Buffer, objects?: string) {
  const result = spawnSync(
    '/usr/bin/git',
    ['--literal-pathspecs', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
    {
      cwd,
      input,
      timeout: 30000,
      maxBuffer: 256 * 1024 * 1024,
      env: {
        PATH: '/usr/bin:/bin',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_ALLOW_PROTOCOL: '',
        GIT_TERMINAL_PROMPT: '0',
        GIT_NO_LAZY_FETCH: '1',
        GIT_NO_REPLACE_OBJECTS: '1',
        GIT_OPTIONAL_LOCKS: '0',
        GIT_ALTERNATE_OBJECT_DIRECTORIES: objects,
      },
    },
  )
  check(result.status === 0, 'LOCAL_GIT_FAILED')
  return result.stdout
}

// Only the trusted repository and a private index ever execute Git. The isolated tree supplies bytes.
function withIndex<T>({ repo, base }: Baseline, work: (index: Index) => T) {
  commit.parse(base)
  const root = directory(repo)
  check(git(root, ['rev-parse', '--show-toplevel']).toString().trimEnd() === root, 'WRONG_REPOSITORY')
  check(git(root, ['cat-file', '-t', base]).toString() === 'commit\n', 'INVALID_BASE')
  const objects = realpathSync(resolve(root, git(root, ['rev-parse', '--git-path', 'objects']).toString().trimEnd()))
  check(!objects.includes(':'))
  const scratch = mkdtempSync(join(tmpdir(), 'vault-index-'))
  try {
    const invoke = (args: string[], input?: Buffer) => git(scratch, args, input, objects)
    invoke(['init', '-q', '--template=', base.length === 40 ? '--object-format=sha1' : '--object-format=sha256'])
    invoke(['read-tree', base])
    return work({ invoke, repository: sha256(objects) })
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
type Index = { invoke: (args: string[], input?: Buffer) => Buffer; repository: string }

function listing({ invoke }: Index) {
  const output = invoke(['ls-files', '--stage', '-z'])
  check(Buffer.from(output.toString()).equals(output))
  const files = new Map<string, { mode: string; oid: string }>()
  for (const line of output.toString().split('\0')) {
    if (!line) continue
    const match = /^(100644|100755) ([0-9a-f]+) 0\t([^\0]+)$/.exec(line)
    check(match, 'UNSUPPORTED_TREE_ENTRY')
    const [, mode, oid, path] = match
    check(path && mode && oid && path.split('/').every((p) => p && !/^(\.|\.\.|\.git)$/i.test(p) && !p.includes('\\')))
    files.set(path, { mode, oid })
  }
  return files
}

function blobId(data: Buffer, base: string) {
  return createHash(base.length === 40 ? 'sha1' : 'sha256')
    .update('blob ' + data.length + '\0')
    .update(data)
    .digest('hex')
}

function changedFile(path: string, mode: '100644' | '100755', data: Buffer, tracked: boolean): Entry {
  return { path, mode, change: tracked ? 'modified' : 'added', bytes: data.length, sha256: sha256(data) }
}

function snapshot(index: Index, tree: string, base: string, paths: string[]) {
  check(Array.isArray(paths) && paths.length > 0 && paths.length <= 500)
  const allowed = new Set(paths)
  check(new Set(paths.map((p) => p.normalize().toLowerCase())).size === paths.length)
  for (const path of paths) validate(path)
  const before = listing(index)
  const present = new Set<string>()
  let bytes = 0
  const files: Entry[] = []
  function walk(dir: string) {
    for (const name of readdirSync(join(tree, dir))) {
      const path = join(dir, name)
      const absolute = join(tree, path)
      const st = lstatSync(absolute)
      if (path === '.git' && (st.isFile() || st.isDirectory())) continue
      if (st.isDirectory()) {
        walk(path)
        continue
      }
      check(st.isFile() && st.nlink === 1)
      const original = before.get(path)
      check(original || allowed.has(path), 'OUT_OF_SCOPE')
      const { data, mode } = regular(absolute, allowed.has(path) ? limit - bytes : 256 * 1024 * 1024)
      present.add(path)
      const oid = blobId(data, base)
      if (original?.oid === oid && original.mode === mode) continue
      check(allowed.has(path), 'OUT_OF_SCOPE')
      inspect(data)
      bytes += data.length
      check(index.invoke(['hash-object', '-w', '--stdin'], data).toString().trim() === oid)
      index.invoke(['update-index', '--add', '--cacheinfo', mode, oid, path])
      files.push(changedFile(path, mode, data, !!original))
    }
  }
  walk('')
  for (const path of before.keys())
    if (!present.has(path)) {
      check(allowed.has(path), 'OUT_OF_SCOPE')
      index.invoke(['update-index', '--force-remove', '--', path])
      files.push({ path, change: 'deleted' })
    }
  for (const path of paths) {
    check(before.has(path) || present.has(path), 'MISSING_PATH')
    const original = before.get(path)
    if (original) inspect(index.invoke(['cat-file', 'blob', original.oid]))
  }
  check(files.length, 'EMPTY_ARTIFACT')
  const patch = index.invoke([
    'diff',
    '--cached',
    '--binary',
    '--full-index',
    '--no-renames',
    '--no-ext-diff',
    '--no-textconv',
    base,
    '--',
  ])
  check(patch.length > 0 && patch.length <= limit, 'PATCH_SIZE')
  const result = index.invoke(['write-tree'])
  index.invoke(['read-tree', base])
  index.invoke(['apply', '--cached', '--whitespace=nowarn', '-'], patch)
  check(result.equals(index.invoke(['write-tree'])), 'VERIFY_FAILED')
  return { files: files.sort((a, b) => (a.path < b.path ? -1 : 1)), patch: patch.toString('base64') }
}

export const reviewBytes = 48000
function manifest({ patch, ...metadata }: Artifact, digest: string) {
  const bytes = Buffer.byteLength(patch, 'base64')
  return { ...metadata, digest, bytes, reviewRequired: bytes > reviewBytes }
}
export type Manifest = ReturnType<typeof manifest>

function load({ vault, digest }: { vault: string; digest: string }) {
  fingerprint.parse(digest)
  localVault(vault)
  const { data } = regular(join(vault, digest), 32 * 1024 * 1024)
  check(sha256(data) === digest, 'CORRUPT_ARTIFACT')
  const item = artifact.parse(JSON.parse(data.toString()))
  for (const file of item.files) validate(file.path)
  return item
}

/** Trusted local review only. The caller supplies the protected digest. */
export function readPatch({ vault, digest }: { vault: string; digest: string }): Buffer {
  return Buffer.from(load({ vault: directory(vault), digest }).patch, 'base64')
}

function sync(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

export async function save(input: Save): Promise<Manifest> {
  const { repo, base, paths, source } = input
  run.parse(source)
  const root = directory(repo)
  const tree = directory(input.tree),
    vault = target(input.vault)
  disjoint(tree, root)
  disjoint(vault, tree)
  disjoint(vault, root)
  const item = withIndex(input, (index) =>
    artifact.parse({ version: 1, repository: index.repository, base, source, ...snapshot(index, tree, base, paths) }),
  )
  const data = Buffer.from(JSON.stringify(item))
  const digest = sha256(data)
  mkdirSync(vault, { recursive: true, mode: 0o700 })
  localVault(vault)
  sync(dirname(vault))
  const temporary = join(vault, randomUUID() + '.tmp')
  const file = join(vault, digest)
  if (missing(file)) {
    const fd = openSync(temporary, 'wx', 0o400)
    try {
      try {
        writeFileSync(fd, data)
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      check(regular(temporary, data.length).data.equals(data), 'WRITE_FAILED')
      // Concurrent publishers of this name have identical bytes. A retry rereads the winner.
      if (missing(file)) renameSync(temporary, file)
    } finally {
      rmSync(temporary, { force: true })
    }
  }
  sync(vault)
  return manifest(load({ vault, digest }), digest)
}

function materialize(index: Index, dir: string, item: Artifact, onto?: string) {
  let before = listing(index)
  const patch = Buffer.from(item.patch, 'base64')
  index.invoke(['apply', '--cached', '--whitespace=nowarn', '-'], patch)
  if (onto && onto !== item.base) {
    // Populate the private object store with the post-image before a three-way application.
    index.invoke(['read-tree', onto])
    before = listing(index)
    index.invoke(['apply', '--cached', '--3way', '--whitespace=nowarn', '-'], patch)
  }
  const files = listing(index)
  const changes = new Map<string, Entry>()
  const blobs = index.invoke(
    ['cat-file', '--batch'],
    Buffer.from(Array.from(files.values(), (f) => f.oid + '\n').join('')),
  )
  let offset = 0
  for (const [path, { mode, oid }] of files) {
    const end = blobs.indexOf(10, offset)
    check(end >= offset)
    const header = blobs.toString('ascii', offset, end).split(' ')
    check(header[0] === oid && header[1] === 'blob')
    const data = blobs.subarray(end + 1, end + 1 + Number(header[2]))
    check(blobId(data, item.base) === oid, 'VERIFY_FAILED')
    offset = end + 2 + data.length
    const file = join(dir, path)
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    writeFileSync(file, data, { flag: 'wx', mode: 0o600 })
    chmodSync(file, mode === '100755' ? 0o755 : 0o644)
    sync(file)
    const actual = regular(file, data.length)
    check(actual.mode === mode && actual.data.equals(data), 'VERIFY_FAILED')
    const original = before.get(path)
    if (original?.oid !== oid || original.mode !== mode) {
      changes.set(path, changedFile(path, actual.mode, actual.data, !!original))
    }
  }
  check(offset === blobs.length)
  for (const path of before.keys()) {
    if (!files.has(path)) changes.set(path, { path, change: 'deleted' })
  }
  check(isDeepStrictEqual(changes, new Map(item.files.map((f) => [f.path, f]))), 'MANIFEST_MISMATCH')
}

export function head(repo: string, ref: string) {
  if (!ref.startsWith('refs/heads/')) throw Error('BRANCH_REQUIRED')
  const root = directory(repo)
  check(git(root, ['rev-parse', '--show-toplevel']).toString().trimEnd() === root, 'WRONG_REPOSITORY')
  git(root, ['check-ref-format', ref])
  return commit.parse(
    git(root, ['rev-parse', '--verify', ref + '^{commit}'])
      .toString()
      .trim(),
  )
}

export function combine(input: Restore, onto: string) {
  return recover(input, commit.parse(onto))
}

export async function restore(input: Restore): Promise<Manifest> {
  return recover(input)
}

function recover(input: Restore, onto?: string) {
  const { base, digest } = input
  const vault = directory(input.vault),
    destination = target(input.destination)
  disjoint(destination, directory(input.repo))
  disjoint(destination, vault)
  check(missing(destination), 'DESTINATION_EXISTS')
  const item = load({ vault, digest })
  check(item.base === base, 'WRONG_BASE')
  return withIndex(input, (index) => {
    check(index.repository === item.repository, 'WRONG_REPOSITORY')
    const stage = mkdtempSync(join(dirname(destination), '.vault-'))
    try {
      if (onto)
        check(index.invoke(['merge-base', item.base, onto]).toString().trim() === item.base, 'BASE_NOT_ANCESTOR')
      materialize(index, stage, item, onto)
      sync(stage)
      check(missing(destination), 'DESTINATION_EXISTS')
      renameSync(stage, destination)
      sync(dirname(destination))
    } catch (error) {
      rmSync(stage, { recursive: true, force: true })
      throw error
    }
    return manifest(item, digest)
  })
}

// Read-only proof of a manual, single-parent integration. Compare the entire tree, not just changed paths.
export function matchTarget(
  input: Baseline & { vault: string; digest: string; ref: string; repository: string; source: string },
) {
  const item = load({ vault: directory(input.vault), digest: input.digest })
  check(
    item.base === input.base && item.source === input.source && item.repository === input.repository,
    'WRONG_COMBINATION',
  )
  const result = head(input.repo, input.ref)
  const [parents, tree] = git(input.repo, ['show', '-s', '--format=%P%n%T', result]).toString().trim().split('\n')
  check(parents === item.base, 'UNEXPECTED_PARENT')
  return withIndex(input, (index) => {
    check(index.repository === item.repository, 'WRONG_REPOSITORY')
    index.invoke(['apply', '--cached', '--whitespace=nowarn', '-'], Buffer.from(item.patch, 'base64'))
    check(index.invoke(['write-tree']).toString().trim() === tree, 'UNEXPECTED_TREE')
    check(head(input.repo, input.ref) === result, 'TARGET_CHANGED')
    return { result, tree }
  })
}

export function manifestFor(vault: string, digest: string) {
  return manifest(load({ vault: directory(vault), digest }), digest)
}
