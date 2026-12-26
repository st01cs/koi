import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rmdir, statfs, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { type HomeFeed, type HomeView, homeCommand, homes } from './desktop-workspace-home.ts'
import { exclusive, read, save } from './local.ts'
import { privatePath } from './shared.ts'
import { cleanupEligibility, createSnapshotTree, handoff, previewSnapshot, worktreeDiff } from './snapshot.ts'
import { git, worktree } from './workspace-git.ts'

const id = z.uuid(),
  hash = z.string().regex(/^[a-f0-9]{64}$/),
  label = z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[\p{L}\p{N} _.-]+$/u)
const path = z
  .string()
  .max(2048)
  .refine((p) => isAbsolute(p) && resolve(p) === p && !p.includes('\0'))
const selection = z
  .array(z.strictObject({ path: z.string().min(1).max(512), version: z.enum(['index', 'working']) }))
  .max(100)
const ref = z
  .string()
  .regex(/^[a-zA-Z0-9][\w./-]{0,255}$/)
  .refine((v) => !v.includes('..'))
const source = z.strictObject({
  id,
  name: label,
  path,
  kind: z.enum(['git', 'folder', 'clone']),
  project: label.optional(),
})
const outcome = z.enum(['success', 'cancelled', 'failed', 'interrupted'])
const item = z.strictObject({
  id,
  name: label,
  source: id.nullable(),
  folder: z.string().regex(/^[a-f0-9-]{36}-[a-zA-Z0-9]{6}$/),
  base: z.string().regex(/^[a-f0-9]{40,64}$/),
  created: z.int(),
  pin: z.strictObject({ note: label, until: z.int().nullable() }).nullable(),
  finish: z.strictObject({ outcome, at: z.int() }).nullable(),
  snapshot: selection,
  initial: hash,
  metadata: hash,
  delivery: z
    .discriminatedUnion('state', [
      z.strictObject({ state: z.literal('received'), digest: hash, receipt: id, patchSha256: hash.optional() }),
      z.strictObject({ state: z.literal('failed'), digest: hash }),
    ])
    .nullable(),
})
const registry = z.strictObject({ sources: z.array(source), items: z.array(item) })
type Item = z.infer<typeof item>
const spec = { id, ref, selection }
const command = z.discriminatedUnion('action', [
  homeCommand,
  z.strictObject({ action: z.literal('list') }),
  z.strictObject({ action: z.literal('scan'), path, depth: z.int().min(0).max(5) }),
  z.strictObject({ action: z.literal('register'), path, name: label, project: label.optional() }),
  z.strictObject({
    action: z.literal('clone'),
    repo: z
      .string()
      .regex(/^[\w-]+\/[\w-][\w.-]{0,99}$/)
      .max(160),
    name: label,
    approveRead: z.literal(true),
  }),
  z.strictObject({ action: z.literal('changes'), id }),
  z.strictObject({ action: z.literal('preview'), cursor: id.optional(), ...spec }),
  z.strictObject({ action: z.literal('create'), reviewed: id.optional(), ...spec, digest: hash, name: label }),
  z.strictObject({ action: z.literal('empty'), name: label }),
  z.strictObject({ action: z.literal('diff'), id, cursor: id.optional() }),
  z.strictObject({ action: z.literal('pin'), id, pin: item.shape.pin }),
  z.strictObject({ action: z.literal('finish'), id, outcome }),
  z.strictObject({ action: z.literal('cleanup'), id, digest: hash }),
  z.strictObject({ action: z.enum(['export', 'handoff']), id, digest: hash, reviewed: id.optional() }),
  z.strictObject({
    action: z.literal('input'),
    id,
    name: label,
    data: z
      .string()
      .max(109228)
      .regex(/^[A-Za-z0-9+/]*={0,2}$/),
  }),
])
export type WorkspaceCommand = z.infer<typeof command>
type Review = {
  base: string
  digest: string
  files: ReturnType<typeof previewSnapshot>['files']
  cursor?: string
  reviewed?: string
  through?: number
  patchSha256?: string
  patch: string
  bytes: number
}
export type WorkspaceView = HomeView & {
  sources: z.infer<typeof source>[]
  items: (Item & {
    cwd: string
    bytes: number
    reason: string
    expires: number | null
    cleanup: string | null
    changes: number | null
  })[]
  free: number
  total: number
  archives: number
  incomplete: boolean
  managed: number
  homeBytes: number
  candidates?: string[]
  choices?: z.infer<typeof selection>
  review?: Review
  result?: string
  target: string
}
function check(ok: unknown): asserts ok {
  if (!ok) throw Error('WORKSPACE_REFUSED')
}
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
// Keep only a short-lived cursor. Recompute the Git digest on every page and again at confirmation.
function reviewSession() {
  let page: { key: string; token: string; end: number; expires: number } | undefined
  function matches(key: string, token?: string) {
    return page && page.key === key && page.token === token && page.expires > performance.now() ? page : undefined
  }
  const single = (patch: Buffer) =>
    patch.length <= 48000 && Buffer.byteLength(JSON.stringify(patch.toString())) <= 64000
  return {
    read(id: string, d: ReturnType<typeof previewSnapshot>, cursor?: string): Review {
      const key = id + ':' + d.digest
      const start = cursor ? matches(key, cursor)?.end : 0
      check(start !== undefined && (!cursor || start < d.patch.length))
      const small = single(d.patch)
      let end = small ? d.patch.length : Math.min(start + 48000, d.patch.length)
      while (end < d.patch.length && (d.patch[end]! & 0xc0) === 0x80) end--
      let patch = d.patch.subarray(start, end).toString()
      if (Buffer.byteLength(JSON.stringify(patch)) > 64000) {
        end = start + 10000
        while (end < d.patch.length && (d.patch[end]! & 0xc0) === 0x80) end--
        patch = d.patch.subarray(start, end).toString()
      }
      check(!d.patch.length || end > start)
      const token = randomUUID()
      if (!small) page = { key, token, end, expires: performance.now() + 600000 }
      return {
        base: d.base,
        digest: d.digest,
        files: d.files,
        patchSha256: sha(d.patch),
        patch,
        bytes: d.patch.length,
        through: end,
        ...(!small && (end < d.patch.length ? { cursor: token } : { reviewed: token })),
      }
    },
    allowed(id: string, d: ReturnType<typeof previewSnapshot>, token?: string) {
      return single(d.patch) || matches(id + ':' + d.digest, token)?.end === d.patch.length
    },
  }
}
type Diff = ReturnType<typeof worktreeDiff>
function manifest(diff: Diff) {
  return Buffer.from(
    JSON.stringify({
      version: 1,
      base: diff.base,
      bytes: diff.patch.length,
      sha256: sha(diff.patch),
      files: diff.files,
    }) + '\n',
  )
}
async function verifyFile(file: string, expected: Buffer) {
  await privatePath(file)
  const stat = await lstat(file)
  check(stat.nlink === 1 && stat.size === expected.length && (await realpath(file)) === file)
  check((await readFile(file)).equals(expected))
}
type Entry = { path: string; dir: boolean; signature: string }
function signature(path: string, s: import('node:fs').Stats) {
  return JSON.stringify([path, s.dev, s.ino, s.mode, s.size, s.mtimeMs, s.ctimeMs])
}
async function measure(dir: string, manifest?: Entry[]) {
  const digest = createHash('sha256')
  let bytes = 0,
    count = 0
  const device = (await lstat(dir)).dev
  async function visit(p: string) {
    const s = await lstat(p)
    check(++count <= 100000 && s.dev === device && s.uid === process.getuid?.() && !s.isSymbolicLink())
    const key = signature(p, s)
    digest.update(key)
    manifest?.push({ path: p, dir: s.isDirectory(), signature: key })
    if (s.isDirectory()) {
      for (const name of (await readdir(p)).sort()) await visit(join(p, name))
    } else {
      check(s.isFile() && s.nlink === 1)
      bytes += s.size
    }
  }
  await visit(dir)
  return { bytes, digest: digest.digest('hex') }
}
// Do not recursively remove a live directory: a new, unreviewed entry must survive.
async function removeReviewed(dir: string, initial: string) {
  const entries: Entry[] = []
  check((await measure(dir, entries)).digest === initial)
  for (const entry of entries.reverse()) {
    check((await realpath(entry.path)) === entry.path)
    if (entry.dir) await rmdir(entry.path)
    else {
      check(signature(entry.path, await lstat(entry.path)) === entry.signature)
      await unlink(entry.path)
    }
  }
}
async function inspect(dir: string) {
  check((await realpath(dir)) === dir)
  await privatePath(dir, true)
}
async function sourceKind(p: string) {
  const marker = await lstat(join(p, '.git')).catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
  if (!marker) return 'folder' as const
  check(marker.isDirectory() && (await git(p, 'rev-parse', '--show-toplevel')) === p)
  const keys = await git(p, 'config', '--local', '--name-only', '--list')
  check(
    !keys
      .split('\n')
      .some((k) =>
        /^(?:filter\.|include|core\.(?:worktree|sshcommand)|extensions\.worktreeconfig|remote\..*\.promisor)/i.test(k),
      ),
  )
  return 'git' as const
}
async function clone(root: string, repo: string) {
  const socket = process.env.SSH_AUTH_SOCK
  check(socket && isAbsolute(socket) && (await lstat(socket)).isSocket())
  const dir = await mkdtemp(join(root, 'clone-'))
  await promisify(execFile)(
    '/usr/bin/git',
    ['-c', 'core.hooksPath=/dev/null', 'clone', '--no-checkout', '--', `git@github.com:${repo}.git`, dir],
    {
      cwd: root,
      timeout: 60000,
      env: {
        PATH: '/usr/bin:/bin',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_ALLOW_PROTOCOL: 'ssh',
        GIT_SSH_COMMAND:
          '/usr/bin/ssh -F /dev/null -o BatchMode=yes -o StrictHostKeyChecking=yes -o UpdateHostKeys=no -o ForwardAgent=no',
        SSH_AUTH_SOCK: socket,
      },
    },
  )
  await git(dir, 'remote', 'remove', 'origin')
  await git(dir, 'checkout', 'HEAD', '--', '.')
  return dir
}
function tree(root: string, w: Item) {
  check(w.folder.startsWith(w.id + '-'))
  const directory = join(root, w.folder)
  return { directory, cwd: join(directory, 'work'), base: w.base, branch: 'runner/' + w.id }
}
async function gitMetadata(directory: string) {
  const metadata = createHash('sha256')
  for (const name of [
    'work/.git',
    'base.git/config',
    'base.git/worktrees/work/commondir',
    'base.git/worktrees/work/gitdir',
  ]) {
    const p = join(directory, name)
    check((await realpath(p)) === p && (await lstat(p)).size < 65536)
    metadata.update(await readFile(p))
  }
  return metadata.digest('hex')
}
async function status(root: string, w: Item): Promise<WorkspaceView['items'][number]> {
  const t = tree(root, w),
    expires = w.finish ? w.finish.at + (w.finish.outcome === 'success' ? 1 : 7) * 86400000 : null
  const view = { ...w, cwd: t.cwd, expires, bytes: 0, cleanup: null, changes: null }
  try {
    await inspect(t.directory)
    const usage = await measure(t.directory)
    view.bytes = usage.bytes
    check((await gitMetadata(t.directory)) === w.metadata)
    const diff = worktreeDiff(t),
      delivery = w.delivery
    if (delivery?.state === 'received') {
      await inspect(join(root, 'inbox'))
      const file = join(root, 'inbox', delivery.receipt + '.patch')
      check(delivery.digest === diff.digest)
      await verifyFile(file, diff.patch)
      if (delivery.patchSha256) {
        check(delivery.patchSha256 === sha(diff.patch))
        await verifyFile(file + '.json', manifest(diff))
      }
    }
    const pinned = w.pin && (w.pin.until === null || w.pin.until > Date.now())
    const reason = pinned
      ? 'pinned'
      : diff.files.length && delivery?.state !== 'received'
        ? 'pending'
        : !w.finish
          ? 'open'
          : !expires || Date.now() < expires
            ? 'retained'
            : usage.digest !== w.initial ||
                !cleanupEligibility(root, t, {
                  outcome: w.finish.outcome,
                  finishedAt: w.finish.at,
                  active: false,
                  pinned: false,
                  referenced: false,
                  handoff: delivery,
                })
              ? 'changed'
              : 'safe'
    return {
      ...view,
      changes: diff.files.length,
      reason,
      cleanup: reason === 'safe' ? sha(JSON.stringify([w, usage.digest])) : null,
    }
  } catch {
    return { ...view, reason: 'unknown' }
  }
}
export function createWorkspaces(root: string, feed: HomeFeed = () => []) {
  const dir = join(root, 'desktop-workspaces'),
    file = join(dir, 'index.json')
  const pages = reviewSession()
  let identity: string | undefined
  return async (input: unknown): Promise<WorkspaceView> => {
    try {
      const c = command.parse(input)
      await inspect(root)
      if (!identity)
        await mkdir(dir, { mode: 0o700 }).catch((e) => {
          if (e.code !== 'EEXIST') throw e
        })
      await inspect(dir)
      const st = await lstat(dir),
        key = `${st.dev}:${st.ino}`
      identity ??= key
      check(identity === key)
      return await exclusive(join(dir, 'lock'), async () => {
        const db = (await read(file, registry)) ?? registry.parse({ sources: [], items: [] })
        const extra: Partial<WorkspaceView> = {}
        const disk = await statfs(dir),
          free = disk.bavail * disk.bsize
        if (['create', 'clone', 'empty', 'input', 'handoff', 'export'].includes(c.action)) check(free > 5e9)
        if (c.action === 'clone' || c.action === 'create') check(free > 10e9)
        async function local(p: string) {
          check(
            p !== '/' &&
              p !== homedir() &&
              p !== root &&
              !p.startsWith(root + '/') &&
              !root.startsWith(p + '/') &&
              (await realpath(p)) === p &&
              (await lstat(p)).isDirectory(),
          )
        }
        async function getSource(key: string) {
          const s = db.sources.find((s) => s.id === key)
          check(s)
          if (s.kind === 'clone') {
            check(s.path.startsWith(dir + '/clone-'))
            await inspect(s.path)
          } else await local(s.path)
          check((await sourceKind(s.path)) === (s.kind === 'folder' ? 'folder' : 'git'))
          return s
        }
        let dirty = false
        if (c.action === 'home') {
          check(c.operation === 'compare' || free > 5e9)
          Object.assign(extra, await homes(feed, dir, c))
        } else if (c.action === 'scan') {
          await local(c.path)
          const found: string[] = []
          let count = 0
          async function walk(p: string, n: number) {
            check(++count <= 1000)
            if ((await sourceKind(p)) === 'git') {
              found.push(p)
              return
            }
            if (n)
              for (const e of await readdir(p, { withFileTypes: true }))
                if (
                  e.isDirectory() &&
                  !/^(\.|node_modules$|build$|dist$|target$|vendor$|coverage$|out$|__pycache__$)/i.test(e.name)
                )
                  await walk(join(p, e.name), n - 1)
          }
          await walk(c.path, c.depth)
          extra.candidates = found
        } else if (c.action === 'register' || c.action === 'clone') {
          check(db.sources.length < 100 && !db.sources.some((s) => s.name === c.name))
          if (c.action === 'register') await local(c.path)
          const p = c.action === 'clone' ? await clone(dir, c.repo) : c.path
          db.sources.push({
            id: randomUUID(),
            path: p,
            name: c.name,
            kind: c.action === 'clone' ? 'clone' : await sourceKind(p),
            project: c.action === 'register' ? c.project : undefined,
          })
          dirty = true
        } else if (c.action === 'changes') {
          const s = await getSource(c.id)
          check(s.kind !== 'folder')
          const choices: z.infer<typeof selection> = []
          for (const version of ['index', 'working'] as const) {
            const raw =
              version === 'index'
                ? await git(
                    s.path,
                    'diff',
                    '--cached',
                    '--name-only',
                    '--no-renames',
                    '--no-ext-diff',
                    '--no-textconv',
                    '-z',
                    'HEAD',
                    '--',
                  )
                : await git(s.path, 'ls-files', '--modified', '--deleted', '--others', '--exclude-standard', '-z')
            for (const path of new Set(raw.split('\0')))
              if (path && !/(^|\/)\.|secret|credential|password|token|\.pem$|\.key$/i.test(path))
                choices.push({ version, path })
          }
          extra.choices = choices.slice(0, 500)
          check(Buffer.byteLength(JSON.stringify(extra.choices)) < 60000)
        } else if (c.action === 'preview' || c.action === 'create' || c.action === 'empty') {
          const uid = randomUUID()
          let p: string, base: string, snapshot: ReturnType<typeof previewSnapshot> | undefined
          if (c.action === 'empty') {
            p = await mkdtemp(join(dir, 'seed-'))
            await git(p, 'init')
            await git(
              p,
              '-c',
              'user.name=koi',
              '-c',
              'user.email=koi@example.invalid',
              'commit',
              '--allow-empty',
              '-m',
              'Empty workspace',
            )
            base = await git(p, 'rev-parse', 'HEAD')
          } else {
            const s = await getSource(c.id)
            check(s.kind !== 'folder')
            p = s.path
            base = await git(p, 'rev-parse', '--verify', '--end-of-options', `${c.ref}^{commit}`)
            check(/^[a-f0-9]{40,64}$/.test(base))
            if (c.selection.length) {
              snapshot = previewSnapshot(p, c.selection)
              check(snapshot.base === base)
            }
            const digest = snapshot?.digest ?? sha(JSON.stringify([s.id, base]))
            if (c.action === 'preview') {
              check(!c.cursor || snapshot)
              extra.review = snapshot
                ? pages.read(c.id, snapshot, c.cursor)
                : { base, digest, files: [], patch: '', bytes: 0 }
            } else check(digest === c.digest && (!snapshot || pages.allowed(c.id, snapshot, c.reviewed)))
          }
          if (c.action !== 'preview') {
            const t =
              snapshot && c.action === 'create'
                ? await createSnapshotTree(snapshot, dir, uid, c.digest)
                : await worktree(p, dir, uid, base)
            const initial = (await measure(t.directory)).digest
            db.items.unshift({
              id: uid,
              name: c.name,
              folder: t.directory.slice(dir.length + 1),
              base,
              initial,
              metadata: await gitMetadata(t.directory),
              source: c.action === 'empty' ? null : c.id,
              created: Date.now(),
              pin: null,
              finish: null,
              snapshot: c.action === 'empty' ? [] : c.selection,
              delivery: null,
            })
            dirty = true
          }
        } else if (c.action !== 'list') {
          const w = db.items.find((w) => w.id === c.id)
          check(w)
          const t = tree(dir, w)
          if (c.action === 'pin') {
            w.pin = c.pin
            dirty = true
          } else if (c.action === 'finish') {
            check(!w.finish)
            w.finish = { outcome: c.outcome, at: Date.now() }
            dirty = true
          } else if (c.action === 'cleanup') {
            const before = await statfs(dir)
            check((await status(dir, w)).cleanup === c.digest)
            await removeReviewed(t.directory, w.initial)
            db.items = db.items.filter((x) => x !== w)
            dirty = true
            extra.result = String(Math.max(0, ((await statfs(dir)).bavail - before.bavail) * before.bsize))
          } else {
            await inspect(t.directory)
            await measure(t.directory)
            check((await gitMetadata(t.directory)) === w.metadata)
            if (c.action === 'input') {
              check(
                !w.finish &&
                  !w.delivery &&
                  !/^\.|secret|token|credential|password|\.env|\.(key|pem|pfx|p12)$|id_rsa|id_ed25519|agents\.md/i.test(
                    c.name,
                  ),
              )
              const bytes = Buffer.from(c.data, 'base64')
              check(
                bytes.length <= 81920 &&
                  bytes.toString('base64') === c.data &&
                  !/PRIVATE KEY|password|secret|token|api[_-]?key|authorization|Bearer |ghp_|github_pat_|sk-|AKIA|:\/\/[^/\s]+:[^/\s]+@/i.test(
                    bytes.toString(),
                  ),
              )
              const folder = join(t.directory, 'inputs')
              await mkdir(folder, { mode: 0o700 }).catch((e) => {
                if (e.code !== 'EEXIST') throw e
              })
              await inspect(folder)
              await writeFile(join(folder, c.name), bytes, { flag: 'wx', mode: 0o400 })
              extra.result = join(folder, c.name)
            } else {
              const diff = worktreeDiff(t)
              if (c.action === 'diff') extra.review = pages.read(c.id, diff, c.cursor)
              else {
                check(diff.digest === c.digest && diff.files.length && pages.allowed(c.id, diff, c.reviewed))
                async function deliver() {
                  const destination = join(dir, c.action === 'handoff' ? 'inbox' : 'exports')
                  await mkdir(destination, { mode: 0o700 }).catch((e) => {
                    if (e.code !== 'EEXIST') throw e
                  })
                  await inspect(destination)
                  const receipt = randomUUID(),
                    target = join(destination, receipt + '.patch')
                  const options = { flag: 'wx', mode: 0o600, flush: true }
                  const metadata = manifest(diff)
                  await writeFile(target + '.json', metadata, options)
                  await writeFile(target, diff.patch, options)
                  await verifyFile(target, diff.patch)
                  await verifyFile(target + '.json', metadata)
                  check(worktreeDiff(t).digest === diff.digest)
                  extra.result = target
                  return { receipt, digest: diff.digest }
                }
                if (c.action === 'export') await deliver()
                else {
                  const prior = w.delivery
                  if (
                    prior?.state === 'received' &&
                    prior.patchSha256 === sha(diff.patch) &&
                    prior.digest === diff.digest &&
                    (await status(dir, w)).reason !== 'unknown'
                  )
                    extra.result = join(dir, 'inbox', prior.receipt + '.patch')
                  else {
                    const result = await handoff(t, c.digest, deliver)
                    w.delivery = item.shape.delivery.parse(
                      result.state === 'received' ? { ...result, patchSha256: sha(diff.patch) } : result,
                    )
                  }
                  dirty = true
                }
              }
            }
          }
        }
        if (dirty) await save(file, registry.parse(db))
        if (!extra.homes) Object.assign(extra, await homes(feed, dir).catch(() => ({ homes: [] })))
        const items = []
        for (const w of db.items) items.push(await status(dir, w))
        let incomplete = items.some((w) => w.reason === 'unknown')
        let archives = 0,
          managed = 0,
          homeBytes = 0
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          const p = join(dir, entry.name)
          if (['inbox', 'exports'].includes(entry.name) || /^(clone|seed)-/.test(entry.name)) {
            try {
              check(entry.isDirectory())
              await inspect(p)
              const { bytes } = await measure(p)
              if (['inbox', 'exports'].includes(entry.name)) archives += bytes
              else managed += bytes
            } catch {
              incomplete = true
            }
          }
          if (entry.isFile() && entry.name.startsWith('home-')) homeBytes += (await lstat(p)).size
        }
        return JSON.parse(
          JSON.stringify({
            ...extra,
            sources: db.sources,
            items,
            free,
            total: disk.blocks * disk.bsize,
            archives,
            incomplete,
            managed,
            homeBytes,
            target: dir,
          }),
        ) as WorkspaceView
      })
    } catch {
      throw Error('WORKSPACE_REFUSED')
    }
  }
}

// One untouched, expired, finished workspace per sweep. Recheck the digest under the registry lock.
export async function sweepExpired(call: ReturnType<typeof createWorkspaces>, idle: () => boolean) {
  if (!idle()) return
  const view = await call({ action: 'list' })
  if (view.incomplete) return
  const candidate = view.items.find(
    (w) => w.cleanup && w.reason === 'safe' && !w.changes && !w.pin && !w.snapshot.length && !w.delivery,
  )
  if (candidate && idle()) await call({ action: 'cleanup', id: candidate.id, digest: candidate.cleanup })
}
