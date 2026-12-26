import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { resumeVersion } from './rework.ts'
import { save } from './vault.ts'

it('AC-SD-05/06 only hands the authorized returned version to a fresh writer, once', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'continuity-')))
  try {
    const repo = join(root, 'origin'),
      vault = join(root, 'archive'),
      tree = join(root, 'v1')
    const destination = join(root, 'next')
    mkdirSync(repo)
    const git = (...args: string[]) =>
      execFileSync(
        '/usr/bin/git',
        [
          '-c',
          'core.hooksPath=/dev/null',
          '-c',
          'user.name=Synthetic',
          '-c',
          'user.email=synthetic@example.invalid',
          ...args,
        ],
        { cwd: repo, env: { PATH: '/bin:/usr/bin', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } },
      )
        .toString()
        .trim()
    git('init', '-q', '--template=')
    writeFileSync(join(repo, 'message'), 'base')
    git('add', '.')
    git('commit', '-qm', 'base')
    const base = git('rev-parse', 'HEAD')
    mkdirSync(tree)
    writeFileSync(join(tree, 'message'), 'v1-only')
    const paths = ['message']
    const v1 = await save({ repo, vault, source: randomUUID(), base, tree, paths })
    rmSync(tree, { recursive: true })
    writeFileSync(join(repo, 'message'), 'new target')
    git('commit', '-qam', 'target')
    const grant = {
      workspace: randomUUID(),
      issue: randomUUID(),
      revision: 1,
      submissionId: randomUUID(),
      reviewId: randomUUID(),
      version: 1,
      connection: randomUUID(),
      generation: 1,
      runId: randomUUID(),
      source: { runId: v1.source, digest: v1.digest },
      base,
      repository: v1.repository,
    }
    const request = { repo, vault, destination, grant }
    for (const changed of [
      { connection: randomUUID() },
      { generation: 2 },
      { reviewId: randomUUID() },
      { source: { ...grant.source, digest: 'f'.repeat(64) } },
      null,
    ]) {
      await expect(resumeVersion(request, () => changed && { ...grant, ...changed })).rejects.toThrow()
      expect(existsSync(destination)).toBe(false)
    }
    let reads = 0
    await expect(resumeVersion(request, () => (++reads === 1 ? grant : null))).rejects.toThrow('RESTORE_REVOKED')
    expect(existsSync(destination)).toBe(false)
    const ready = await resumeVersion(request, () => grant)
    expect(ready.digest).toBe(v1.digest)
    expect(readFileSync(join(destination, 'message'), 'utf8')).toBe('v1-only')
    writeFileSync(join(destination, 'message'), 'v1-only refined')
    await expect(resumeVersion(request, () => grant)).rejects.toThrow()
    expect(readFileSync(join(destination, 'message'), 'utf8')).toBe('v1-only refined')
    expect(readFileSync(join(repo, 'message'), 'utf8')).toBe('new target')
    const v2 = await save({ repo, base, tree: destination, source: grant.runId, paths, vault })
    expect(v2.digest).not.toBe(v1.digest)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 30000)
