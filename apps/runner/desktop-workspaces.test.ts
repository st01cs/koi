import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWorkspaces, sweepExpired } from './desktop-workspaces.ts'
import { git } from './workspace-git.ts'

let root: string, repo: string, state: string, call: ReturnType<typeof createWorkspaces>
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'koi-desk-')))
  repo = join(root, 'source')
  state = join(root, 'state')
  await mkdir(state, { mode: 0o700 })
  call = createWorkspaces(state)
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})
it('rejects unknown fields, broad roots, paths into state, unapproved clones and redirected storage', async () => {
  for (const c of [
    { action: 'list', directWrite: true },
    { action: 'scan', path: root, depth: 1 },
    { action: 'register', path: state, name: 'unsafe' },
    { action: 'clone', repo: 'a/b', name: 'test' },
    { action: 'push' },
  ])
    await expect(call(c)).rejects.toThrow('WORKSPACE_REFUSED')
  await call({ action: 'list' })
  const dir = join(state, 'desktop-workspaces')
  await rename(dir, dir + '-offline')
  await symlink(root, dir)
  await expect(call({ action: 'list' })).rejects.toThrow()
})
it('keeps the original source and index intact while rechecking snapshot and handoff versions', async () => {
  await git(root, 'init', repo)
  await writeFile(join(repo, 'a'), 'start\n')
  await writeFile(join(repo, 'b'), 'remove\n')
  await git(repo, 'add', '.')
  await git(repo, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'start')
  await writeFile(join(repo, 'a'), 'staged\n')
  await git(repo, 'add', 'a')
  await writeFile(join(repo, 'a'), 'later\n')
  await rm(join(repo, 'b'))
  await writeFile(join(repo, 'extra'), 'safe')
  await writeFile(join(repo, '.env'), 'excluded')
  const before = await git(repo, 'status', '--porcelain')
  const scan = await call({ action: 'scan', path: repo, depth: 0 })
  expect(scan.candidates).toEqual([repo])
  expect(scan.sources).toHaveLength(0)
  const { id } = (await call({ action: 'register', path: repo, name: 'project' })).sources[0]!
  const { choices } = await call({ action: 'changes', id })
  expect(choices?.map((f) => f.path)).not.toContain('.env')
  const spec = { id, ref: 'HEAD', selection: choices!.filter((f) => f.path !== 'a' || f.version === 'index') }
  const { review } = await call({ action: 'preview', ...spec })
  expect(review?.files.map((f) => f.change)).toEqual(['modified', 'deleted', 'added'])
  const create = { action: 'create', ...spec, name: 'test', digest: review!.digest }
  await writeFile(join(repo, 'extra'), 'changed')
  await expect(call(create)).rejects.toThrow()
  await writeFile(join(repo, 'extra'), 'safe')
  const w = (await call(create)).items[0]!
  expect(await readFile(join(w.cwd, 'a'), 'utf8')).toBe('staged\n')
  expect(await git(repo, 'status', '--porcelain')).toBe(before)
  expect(await readFile(join(repo, 'a'), 'utf8')).toBe('later\n')
  expect(await git(repo, 'show', ':a')).toBe('staged')
  const d = (await call({ action: 'diff', id: w.id })).review!
  const spec2 = { id: w.id, digest: d.digest }
  const backup = await call({ action: 'export', ...spec2 })
  expect(await readFile(backup.result!, 'utf8')).toBe(d.patch)
  expect(backup.items[0]?.reason).toBe('pending')
  const inbox = join(state, 'desktop-workspaces', 'inbox')
  await symlink(repo, inbox)
  const failed = await call({ action: 'handoff', ...spec2 })
  expect(failed.items[0]?.delivery?.state).toBe('failed')
  expect(failed.items[0]?.cleanup).toBeNull()
  await rm(inbox)
  const result = await call({ action: 'handoff', ...spec2 })
  expect(result.items[0]?.delivery?.state).toBe('received')
  await writeFile(join(w.cwd, 'a'), 'other')
  await expect(call({ action: 'export', ...spec2 })).rejects.toThrow()
  expect((await createWorkspaces(state)({ action: 'list' })).items[0]?.reason).toBe('unknown')
}, 60000)
it.each([
  ['success', 1],
  ['cancelled', 7],
] as const)(
  'protects pins, new files and missing storage at the %s boundary',
  async (outcome, days) => {
    const w = (await call({ action: 'empty', name: 'new' })).items[0]!,
      id = w.id
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now())
    const end = (await call({ action: 'finish', id, outcome })).items[0]!.finish!.at + days * 86400000
    clock.mockReturnValue(end - 1)
    expect((await call({ action: 'list' })).items[0]?.cleanup).toBeNull()
    clock.mockReturnValue(end)
    expect((await call({ action: 'pin', id, pin: { note: 'keep', until: null } })).items[0]?.reason).toBe('pinned')
    const digest = (await call({ action: 'pin', id, pin: null })).items[0]!.cleanup
    expect(digest).toBeTruthy()
    if (days === 1) {
      await writeFile(join(w.cwd, 'new'), 'keep')
      await expect(call({ action: 'cleanup', id, digest })).rejects.toThrow()
      expect(await readFile(join(w.cwd, 'new'), 'utf8')).toBe('keep')
    } else expect((await call({ action: 'cleanup', id, digest })).items).toHaveLength(0)
  },
  60000,
)
it('keeps dragged inputs outside the output patch and refuses overwrite and secrets', async () => {
  const w = (await call({ action: 'empty', name: 'chat' })).items[0]!,
    id = w.id
  const input = { action: 'input', id, name: 'brief.txt', data: Buffer.from('private brief').toString('base64') }
  const copy = await call(input)
  expect(await readFile(copy.result!, 'utf8')).toBe('private brief')
  await expect(call(input)).rejects.toThrow()
  await expect(
    call({ ...input, name: 'unsafe.txt', data: Buffer.from('token=sensitive').toString('base64') }),
  ).rejects.toThrow()
  await writeFile(join(w.cwd, 'output.txt'), 'result')
  const patch = (await call({ action: 'diff', id })).review!.patch
  expect(patch).toContain('result')
  expect(patch).not.toContain('private brief')
  await symlink(repo, join(w.cwd, 'link'))
  await expect(call({ action: 'diff', id })).rejects.toThrow()
}, 60000)
it('keeps a conflicted Home copy when syncing, denies export and stops on revocation', async () => {
  const dir = join(state, 'desktop-workspaces')
  const entry = {
    id: crypto.randomUUID(),
    space: crypto.randomUUID(),
    bot: crypto.randomUUID(),
    agent: crypto.randomUUID(),
    name: 'Guide.md',
    content: 'published',
    version: 1,
    expires: Date.now() + 120000,
    allowExport: false,
  }
  let revoked = false
  call = createWorkspaces(state, () => (revoked ? [] : [entry]))
  const initial = (await call({ action: 'list' })).homes[0]!
  const sync = { action: 'home', key: initial.key, digest: initial.digest, operation: 'sync' }
  await call(sync)
  const file = join(dir, (await readdir(dir)).find((name) => name.endsWith('.txt'))!)
  await chmod(file, 0o600)
  await writeFile(file, 'local change')
  const current = (await call({ action: 'list' })).homes[0]!
  expect(current.conflict).toBe(true)
  const changed = { ...sync, digest: current.digest }
  expect((await call({ ...changed, operation: 'compare' })).comparison).toEqual({
    local: 'local change',
    published: 'published',
  })
  await expect(call({ ...changed, operation: 'export' })).rejects.toThrow()
  const restored = await call(changed)
  expect(restored.homes[0]?.conflict).toBe(false)
  expect(await readFile(file, 'utf8')).toBe('local change')
  revoked = true
  await expect(call({ ...sync, digest: restored.homes[0]!.digest, operation: 'compare' })).rejects.toThrow()
  expect((await call({ action: 'list' })).homes).toEqual([])
})
it('sweeps only while idle, after the full retention period', async () => {
  const w = (await call({ action: 'empty', name: 'temporary' })).items[0]!
  const end = (await call({ action: 'finish', id: w.id, outcome: 'success' })).items[0]!.finish!.at + 86400000
  vi.spyOn(Date, 'now').mockReturnValue(end)
  await sweepExpired(call, () => false)
  expect((await call({ action: 'list' })).items).toHaveLength(1)
  await sweepExpired(call, () => true)
  expect((await call({ action: 'list' })).items).toHaveLength(0)
}, 30000)
it('exports a verifiable portable binary patch and protects stale or corrupted deliveries', async () => {
  const { id, cwd } = (await call({ action: 'empty', name: 'portable' })).items[0]!
  const binary = Buffer.from([0, 255, 1, 2, 0, 128])
  await writeFile(join(cwd, 'data.bin'), binary)
  await writeFile(join(cwd, 'new file.txt'), 'new\n')
  const review = (await call({ action: 'diff', id })).review!
  const request = { action: 'export', id, digest: review.digest }
  await expect(call({ ...request, path: repo })).rejects.toThrow()
  await writeFile(join(cwd, 'new file.txt'), 'changed')
  await expect(call(request)).rejects.toThrow()
  await expect(call({ ...request, action: 'handoff' })).rejects.toThrow()
  await writeFile(join(cwd, 'new file.txt'), 'new\n')
  const target = (await call(request)).result!
  const patch = await readFile(target)
  const metadata = await readFile(target + '.json', 'utf8')
  expect(metadata).not.toContain(root)
  const checksum = createHash('sha256').update(patch).digest('hex')
  expect(JSON.parse(metadata)).toEqual({
    version: 1,
    base: review.base,
    bytes: patch.length,
    sha256: checksum,
    files: review.files,
  })
  expect(review.patchSha256).toBe(checksum)
  await git(root, 'init', repo)
  await git(repo, 'apply', target)
  expect(await readFile(join(repo, 'data.bin'))).toEqual(binary)
  expect(await readFile(join(repo, 'new file.txt'), 'utf8')).toBe('new\n')
  const send = { ...request, action: 'handoff' }
  const inbox = (await call(send)).result!
  expect(await readFile(inbox)).toEqual(patch)
  expect((await call(send)).result).toBe(inbox)
  await writeFile(inbox + '.json', '{}')
  expect((await createWorkspaces(state)({ action: 'list' })).items[0]).toMatchObject({
    reason: 'unknown',
    cleanup: null,
  })
  const retry = (await call(send)).result!
  expect(retry).not.toBe(inbox)
  await writeFile(retry, Buffer.alloc(patch.length))
  expect((await call({ action: 'list' })).items[0]).toMatchObject({ reason: 'unknown', cleanup: null })
}, 60000)

it('requires complete, digest-bound UTF-8 review for large local exports', async () => {
  const w = (await call({ action: 'empty', name: 'large' })).items[0]!
  const file = join(w.cwd, 'large.txt')
  const value = '跨页内容🍀'.repeat(6500) + '\n'
  await writeFile(file, value)
  const diff = { action: 'diff', id: w.id }
  const first = (await call(diff)).review!
  expect(first.cursor).toBeTruthy()
  const save = { action: 'export', id: w.id, digest: first.digest }
  await expect(call({ ...save, reviewed: first.cursor })).rejects.toThrow('WORKSPACE_REFUSED')
  await writeFile(file, 'changed')
  await expect(call({ ...diff, cursor: first.cursor })).rejects.toThrow('WORKSPACE_REFUSED')
  await writeFile(file, value)
  let current = first,
    text = current.patch
  while (current.cursor) {
    const next = (await call({ ...diff, cursor: current.cursor })).review!
    expect(next.through).toBeGreaterThan(current.through!)
    text += next.patch
    current = next
  }
  expect(text).toContain(value)
  expect(current.reviewed).toBeTruthy()
  await expect(createWorkspaces(state)({ ...save, reviewed: current.reviewed })).rejects.toThrow('WORKSPACE_REFUSED')
  const result = await call({ ...save, reviewed: current.reviewed })
  expect(await readFile(result.result!, 'utf8')).toBe(text)
}, 30000)
