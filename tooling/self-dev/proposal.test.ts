import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { references, verifyArtifact } from './check.ts'
import { propose, readIntegration } from './proposal.ts'
import { save } from './vault.ts'

it.runIf(process.platform === 'darwin')(
  'AC-SD-07/08 tests the real combination, blocks conflict and does not advance the target',
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'candidate-')))
    try {
      const repo = join(root, 'origin'),
        vault = join(root, 'vault'),
        tree = join(root, 'candidate')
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
            'user.email=test@example.invalid',
            ...args,
          ],
          { cwd: repo, env: { PATH: '/bin:/usr/bin', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } },
        )
          .toString()
          .trim()
      git('init', '-q', '--template=', '-b', 'target')
      writeFileSync(join(repo, 'message'), 'baseline')
      writeFileSync(join(repo, 'other'), 'first')
      git('add', '.')
      git('commit', '-qm', 'base')
      const base = git('rev-parse', 'HEAD')
      mkdirSync(tree)
      writeFileSync(join(tree, 'message'), 'candidate')
      writeFileSync(join(tree, 'other'), 'first')
      const artifact = await save({ repo, vault, tree, base, paths: ['message'], source: randomUUID() })
      const copy = { repo, vault, artifact }
      const scope = {
        workspace: randomUUID(),
        issue: randomUUID(),
        submissionId: randomUUID(),
        runId: artifact.source,
        version: 2,
        revision: 1,
        ref: 'refs/heads/target',
      }
      const test = 'test "$(cat message)" = candidate'
      expect((await verifyArtifact(copy, 'exit 42')).exitCode).toBe(42)
      const drift = await verifyArtifact(copy, 'echo other > message')
      expect(drift.exitCode).toBe(0)
      expect(drift.afterDigest).not.toBe(drift.beforeDigest)
      const passed = await verifyArtifact(copy, test)
      expect(passed.result).toBe('passed')
      expect(references(vault, artifact.digest)).toEqual([
        'protected:' + artifact.digest,
        'diff:' + passed.beforeDigest,
      ])
      const first = await propose(copy, scope, test)
      expect(first.state).toBe('awaiting-review')
      writeFileSync(join(repo, 'other'), 'advanced')
      git('commit', '-qam', 'advanced')
      const advanced = git('rev-parse', 'HEAD')
      const second = await propose(copy, scope, test)
      expect(second.id).not.toBe(first.id)
      expect(second.plan.target).toBe(advanced)
      expect(second.plan.combination).not.toBe(first.plan.combination)
      expect((await propose(copy, scope, test)).id).toBe(second.id)
      expect((await propose(copy, scope, 'test "$(cat other)" = first')).state).toBe('blocked')
      expect(git('rev-parse', 'HEAD')).toBe(advanced)
      const approval = { proposal: second.id, reviewId: randomUUID(), operator: randomUUID() }
      const read = () => readIntegration(copy, second, async () => approval)
      await expect(readIntegration(copy, second, async () => null)).rejects.toThrow('APPROVAL_REQUIRED')
      await expect(readIntegration(copy, first, async () => approval)).rejects.toThrow('APPROVAL_REQUIRED')
      await expect(read()).rejects.toThrow('UNEXPECTED_PARENT')
      // Simulate an operator on a fixture branch, not the user's repository.
      git('switch', '-qc', 'other-branch')
      writeFileSync(join(repo, 'message'), 'candidate')
      git('commit', '-qam', 'manual fixture')
      const exact = git('rev-parse', 'HEAD')
      git('branch', '-f', 'target', exact)
      const receipt = await read()
      expect(receipt.result).toBe(exact)
      expect(await read()).toEqual(receipt)
      expect(git('rev-list', '--count', advanced + '..target')).toBe('1')
      git('switch', '-qc', 'conflicting', advanced)
      writeFileSync(join(repo, 'message'), 'conflict')
      git('commit', '-qam', 'conflict')
      git('branch', '-f', 'target', 'HEAD')
      await expect(read()).rejects.toThrow('UNEXPECTED_TREE')
      writeFileSync(join(repo, 'other'), 'uncommitted')
      await expect(propose(copy, scope, test)).rejects.toThrow()
      expect(readFileSync(join(repo, 'other'), 'utf8')).toBe('uncommitted')
      expect(git('show', 'HEAD:message')).toBe('conflict')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  },
  60000,
)
