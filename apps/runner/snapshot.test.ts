import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, readFile, writeFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, afterEach, beforeEach } from 'vitest'
import { git, worktree } from './workspace-git.ts'
import { previewSnapshot, createSnapshotTree, worktreeDiff, cleanupEligibility, handoff } from './snapshot.ts'
let root: string, repo: string, runs: string
const commit = (dir: string) =>
  git(dir, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'test')
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'koi-test-')))
  repo = join(root, 'source')
  runs = join(root, 'runs')
  await git(root, 'init', repo)
  for (const name of ['a', 'b', 'c']) await writeFile(join(repo, name), 'base\n')
  await git(repo, 'add', '.')
  await commit(repo)
})
afterEach(() => rm(root, { recursive: true, force: true }))
it('applies only the reviewed versions, including deletion and binary addition', { timeout: 60000 }, async () => {
  await writeFile(join(repo, 'a'), 'staged\n')
  await git(repo, 'add', 'a')
  await writeFile(join(repo, 'a'), 'later\n')
  await rm(join(repo, 'b'))
  await writeFile(join(repo, 'new'), Buffer.from([0, 2]))
  await writeFile(join(repo, 'c'), 'private')
  const index = await readFile(join(repo, '.git/index'))
  const p = previewSnapshot(repo, [
    { path: 'new', version: 'working' },
    { path: 'b', version: 'working' },
    { path: 'a', version: 'index' },
  ])
  expect(p.files.map((f) => f.change)).toEqual(['modified', 'deleted', 'added'])
  expect(p.files[2]?.binary).toBe(true)
  const tree = await createSnapshotTree(p, runs, randomUUID(), p.digest)
  expect(await readFile(join(tree.cwd, 'a'), 'utf8')).toBe('staged\n')
  expect(await readFile(join(tree.cwd, 'c'), 'utf8')).toBe('base\n')
  expect(await readFile(join(tree.cwd, 'new'))).toEqual(Buffer.from([0, 2]))
  await expect(readFile(join(tree.cwd, 'b'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readFile(join(repo, '.git/index'))).toEqual(index)
  expect(await readFile(join(repo, 'a'), 'utf8')).toBe('later\n')
  await writeFile(join(repo, 'new'), 'changed')
  await expect(createSnapshotTree(p, runs, randomUUID(), p.digest)).rejects.toThrow()
})
it('blocks sensitive, linked and out-of-scope paths', { timeout: 60000 }, async () => {
  await symlink('a', join(repo, 'link'))
  await writeFile(join(repo, 'config'), 'api_key=synthetic')
  for (const path of ['link', 'config', '../a', '.env', '.git/config', 'node_modules/a'])
    expect(() => previewSnapshot(repo, [{ path, version: 'working' }])).toThrow()
})
it('requires matching receipt and clean retained tree even after retry', { timeout: 60000 }, async () => {
  const tree = await worktree(repo, runs, randomUUID())
  const day = 86400000
  const state = {
    active: false,
    pinned: false,
    referenced: false,
    finishedAt: 0,
    outcome: 'failed' as const,
    handoff: null,
  }
  expect(cleanupEligibility(runs, tree, state, 7 * day - 1)).toBe(false)
  expect(cleanupEligibility(runs, tree, state, 7 * day)).toBe(true)
  await writeFile(join(tree.cwd, 'a'), 'changed\n')
  const diff = worktreeDiff(tree)
  expect(diff.patch.toString()).toContain('+changed')
  const failed = await handoff(tree, diff.digest, async () => {
    throw Error()
  })
  expect(failed.state).toBe('failed')
  const received = await handoff(tree, diff.digest, async ({ digest }) => ({ digest, receipt: 'accepted' }))
  const done = { ...state, outcome: 'success' as const, handoff: received }
  expect(cleanupEligibility(runs, tree, done, day)).toBe(false)
  await git(tree.cwd, 'add', 'a')
  await commit(tree.cwd)
  expect(cleanupEligibility(runs, tree, { ...done, handoff: failed }, day)).toBe(false)
  expect(cleanupEligibility(runs, tree, done, day - 1)).toBe(false)
  expect(cleanupEligibility(runs, tree, done, day)).toBe(true)
  expect(cleanupEligibility(runs, tree, { ...done, pinned: true }, day)).toBe(false)
  expect(cleanupEligibility(join(root, 'offline'), tree, done, day)).toBe(false)
})
