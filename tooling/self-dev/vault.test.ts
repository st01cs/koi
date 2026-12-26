import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  cpSync,
  existsSync,
  fstatSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { handoff, previewCleanup, reviewPage } from './handoff.ts'
import { readPatch, restore, save } from './vault.ts'

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, fsyncSync: vi.fn(fs.fsyncSync) }
})

let root: string, tree: string, repo: string, vault: string, destination: string, base: string
const paths = ['input', 'old', 'nested/new', 'run', 'image', 'gone']
const request = () => ({ repo, tree, base, paths, vault, source: 'run-1' })
const recovery = (digest: string) => ({ repo, base, vault, digest, destination })
function git(...args: string[]) {
  return execFileSync('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: repo,
    env: { PATH: '/usr/bin:/bin', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: '' },
  })
    .toString()
    .trim()
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vault-'))
  repo = join(root, 'repo')
  tree = join(root, 'tree')
  vault = join(root, 'vault')
  destination = join(root, 'recovered')
  mkdirSync(repo)
  git('init', '-q', '--template=')
  for (const name of ['input', 'old', 'run', 'gone', 'image', 'stable']) writeFileSync(join(repo, name), name)
  git('add', '.')
  git('-c', 'user.name=fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base')
  base = git('rev-parse', 'HEAD')
  git('worktree', 'add', '--detach', '-q', tree, base)
  writeFileSync(join(tree, 'input'), 'selected')
  mkdirSync(join(tree, 'nested'))
  writeFileSync(join(tree, 'nested/new'), 'old')
  rmSync(join(tree, 'old'))
  rmSync(join(tree, 'gone'))
  writeFileSync(join(tree, 'image'), Buffer.from([0, 255, 1]))
  chmodSync(join(tree, 'run'), 0o755)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('AC-SD-03 rejects unsafe scope and never publishes a partial artifact', async () => {
  for (const path of [
    '../input',
    '/input',
    '.git/config',
    '.env',
    'key.pem',
    'credentials.json',
    'nested',
    'missing',
    'input/../old',
  ]) {
    await expect(save({ ...request(), paths: [...paths, path] })).rejects.toThrow()
  }
  await expect(save({ ...request(), paths: ['input'] })).rejects.toThrow()
  await expect(save({ ...request(), tree: repo })).rejects.toThrow()
  await expect(save({ ...request(), vault: join(tree, 'private') })).rejects.toThrow()
  await expect(save({ ...request(), base: 'HEAD' })).rejects.toThrow()
  await expect(save({ ...request(), base: 'a'.repeat(40) })).rejects.toThrow()
  await expect(save({ ...request(), paths: [...paths, 'INPUT'] })).rejects.toThrow()
  const alias = join(root, 'alias')
  symlinkSync(tree, alias)
  await expect(save({ ...request(), tree: alias })).rejects.toThrow(/UNSAFE_DIRECTORY/)
  await expect(save({ ...request(), vault: join(alias, 'exports') })).rejects.toThrow(/UNSAFE_DIRECTORY/)
  writeFileSync(join(tree, 'extra'), 'synthetic')
  await expect(save(request())).rejects.toThrow(/OUT_OF_SCOPE/)
  rmSync(join(tree, 'extra'))
  writeFileSync(join(tree, 'input'), 'token=synthetic')
  await expect(save(request())).rejects.toThrow(/SENSITIVE/)
  rmSync(join(tree, 'input'))
  linkSync(join(repo, 'input'), join(tree, 'input'))
  await expect(save(request())).rejects.toThrow()
  rmSync(join(tree, 'input'))
  symlinkSync(join(repo, 'input'), join(tree, 'input'))
  await expect(save(request())).rejects.toThrow()
  rmSync(join(tree, 'input'))
  writeFileSync(join(tree, 'input'), 'selected')
  rmSync(join(tree, 'nested'), { recursive: true })
  symlinkSync(repo, join(tree, 'nested'))
  await expect(save(request())).rejects.toThrow()
  expect(existsSync(vault) ? readdirSync(vault) : []).toEqual([])
}, 30000)

it('AC-SD-03 restores the complete baseline and exact approved overlay in a fresh process', async () => {
  const saved = await save(request())
  expect(saved).toMatchObject({ base, source: 'run-1', digest: expect.stringMatching(/^[a-f0-9]{64}$/) })
  expect(saved.files).toEqual([
    { path: 'gone', change: 'deleted' },
    {
      path: 'image',
      change: 'modified',
      mode: '100644',
      bytes: 3,
      sha256: '47ffa3ea45a70b8a41c2c0825df323c00a8b7a01c1ea06083cc41dddcc001123',
    },
    { path: 'input', change: 'modified', mode: '100644', bytes: 8, sha256: expect.any(String) },
    { path: 'nested/new', change: 'added', mode: '100644', bytes: 3, sha256: expect.any(String) },
    { path: 'old', change: 'deleted' },
    { path: 'run', change: 'modified', mode: '100755', bytes: 3, sha256: expect.any(String) },
  ])
  rmSync(tree, { recursive: true })
  writeFileSync(join(repo, 'stable'), 'dirty')
  const script =
    "import {restore} from './tooling/self-dev/vault.ts'; process.stdout.write(JSON.stringify(await restore(JSON.parse(process.argv[1]))))"
  const result = execFileSync(
    process.execPath,
    ['--input-type=module', '-e', script, JSON.stringify(recovery(saved.digest))],
    { env: { PATH: '/usr/bin:/bin' } },
  )
  expect(JSON.parse(result.toString())).toEqual(saved)
  expect(readdirSync(destination).sort()).toEqual(['image', 'input', 'nested', 'run', 'stable'])
  expect(readFileSync(join(destination, 'input'), 'utf8')).toBe('selected')
  expect(readFileSync(join(destination, 'nested/new'), 'utf8')).toBe('old')
  expect(readFileSync(join(destination, 'stable'), 'utf8')).toBe('stable')
  expect(readFileSync(join(destination, 'image'))).toEqual(Buffer.from([0, 255, 1]))
  expect(statSync(join(destination, 'run')).mode & 0o777).toBe(0o755)
  expect(readFileSync(join(repo, 'stable'), 'utf8')).toBe('dirty')
  await expect(restore(recovery(saved.digest))).rejects.toThrow()
}, 30000)

it('AC-SD-03 rejects a different repository with the same commit and leaves no output on recovery failure', async () => {
  const { digest } = await save(request())
  const other = join(root, 'other')
  mkdirSync(other)
  git('init', '--template=', '-q', other)
  cpSync(join(repo, '.git', 'objects'), join(other, '.git', 'objects'), { recursive: true })
  await expect(restore({ ...recovery(digest), repo: other })).rejects.toThrow(/WRONG_REPOSITORY/)
  const alias = join(root, 'alias')
  symlinkSync(repo, alias)
  await expect(restore({ ...recovery(digest), destination: join(alias, 'subdir') })).rejects.toThrow()
  expect(existsSync(join(repo, 'subdir'))).toBe(false)
  vi.mocked(fsyncSync).mockImplementationOnce(() => {
    throw Error('interrupted restore')
  })
  await expect(restore(recovery(digest))).rejects.toThrow(/interrupted restore/)
  expect(existsSync(destination)).toBe(false)
  expect(readdirSync(root).filter((name) => name.startsWith('.vault-'))).toEqual([])
  expect((await restore(recovery(digest))).digest).toBe(digest)
}, 30000)

it('AC-SD-04 rejects an interrupted write, converges after receipt loss and preserves a damaged sole copy', async () => {
  mkdirSync(vault, { mode: 0o700 })
  const failure = Object.assign(new Error('synthetic disk full'), { code: 'ENOSPC' })
  const native = await vi.importActual<typeof import('node:fs')>('node:fs')
  vi.mocked(fsyncSync).mockImplementation((fd) => {
    if (fstatSync(fd).isFile()) throw failure
    native.fsyncSync(fd)
  })
  try {
    await expect(save(request())).rejects.toMatchObject({ code: 'ENOSPC' })
  } finally {
    vi.mocked(fsyncSync).mockReset()
  }
  expect(readdirSync(vault)).toEqual([])
  const saved = await save(request())
  const retry = await save({ ...request(), paths: [...paths].reverse() })
  expect(retry).toEqual(saved)
  expect(readdirSync(vault)).toEqual([saved.digest])
  const file = join(vault, saved.digest)
  expect(statSync(file).mode & 0o777).toBe(0o400)
  expect(readFileSync(file, 'utf8')).not.toContain(root)
  await expect(restore({ ...recovery(saved.digest), base: 'e'.repeat(40) })).rejects.toThrow(/WRONG_BASE/)
  expect(() => readPatch({ vault, digest: '../repo/input' })).toThrow()
  chmodSync(file, 0o600)
  writeFileSync(file, '{}')
  expect(() => readPatch({ vault, digest: saved.digest })).toThrow(/CORRUPT/)
  await expect(restore(recovery(saved.digest))).rejects.toThrow(/CORRUPT/)
  await expect(save(request())).rejects.toThrow(/CORRUPT/)
  expect(readFileSync(file, 'utf8')).toBe('{}')
  expect(existsSync(destination)).toBe(false)
  rmSync(file)
  symlinkSync(join(repo, 'input'), file)
  await expect(restore(recovery(saved.digest))).rejects.toThrow()
  await expect(save(request())).rejects.toThrow()
  expect(readFileSync(join(repo, 'input'), 'utf8')).toBe('input')
  rmSync(file)
  await expect(restore(recovery(saved.digest))).rejects.toThrow()
}, 30000)

it('AC-SD-04 binds the 48,000-byte review boundary to the complete exported patch', async () => {
  const saveText = (length: number) => {
    writeFileSync(join(tree, 'input'), 'x'.repeat(length))
    return save(request())
  }
  const probe = await saveText(100)
  const length = 48000 - probe.bytes + 100
  const small = await saveText(length)
  const large = await saveText(length + 1)
  expect(small).toMatchObject({ bytes: 48000, reviewRequired: false })
  expect(large).toMatchObject({ bytes: 48001, reviewRequired: true })
  expect(large.digest).not.toBe(small.digest)
  rmSync(tree, { recursive: true })
  for (const item of [small, large]) {
    const bytes = readPatch({ vault, digest: item.digest })
    expect(bytes.length).toBe(item.bytes)
    expect(bytes.toString()).toContain('GIT binary patch')
    expect(bytes.toString()).toContain('x'.repeat(item === small ? length : length + 1))
  }

  const copy = { repo, vault, artifact: large }
  const receiver = join(root, 'local-inbox')
  const all = [reviewPage(copy, 0), reviewPage(copy, 1)]
  expect(all[1]!.total).toBe(2)
  expect(Buffer.concat(all.map((page) => page.bytes))).toEqual(readPatch({ vault, digest: large.digest }))
  expect(() => reviewPage(copy, 2)).toThrow()
  await expect(handoff(copy, receiver, small.digest)).rejects.toThrow('REVIEW_REQUIRED')
  expect(existsSync(receiver)).toBe(false)
  const receipt = await handoff(copy, receiver, large.digest)
  expect(await handoff(copy, receiver, large.digest)).toEqual(receipt)
  expect(readdirSync(receiver)).toEqual([large.digest])
  const state = { finishedAt: 1000, active: false, pinned: false, referenced: false, outcome: 'success' as const }
  const preview = (state: Parameters<typeof previewCleanup>[2], age: number) =>
    previewCleanup(copy, receiver, state, 1000 + age)
  const day = 86400000
  for (const outcome of ['success', 'failed', 'cancelled', 'interrupted'] as const) {
    const ttl = (outcome === 'success' ? 1 : 7) * day
    expect(await preview({ ...state, outcome }, ttl - 1)).toBe('retain')
    expect(await preview({ ...state, outcome }, ttl)).toBe('eligible')
  }
  for (const protectedBy of ['active', 'pinned', 'referenced'])
    expect(await preview({ ...state, [protectedBy]: true }, 8 * day)).toBe('retain')
  rmSync(join(receiver, large.digest))
  expect(await preview(state, 8 * day)).toBe('retain')
  expect(readPatch({ vault, digest: large.digest }).length).toBe(48001)
}, 30000)
