import { createHash } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { executionCheck } from '../../packages/operations/evidence.ts'
import { isolated } from './offline.ts'
import { type Manifest, readPatch, restore, save } from './vault.ts'

export const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')

export function references(vault: string, digest: string) {
  return ['protected:' + digest, 'diff:' + sha256(readPatch({ vault, digest }))]
}

export type Copy = { repo: string; vault: string; artifact: Manifest }

// The trusted supervisor supplies the test, not a command from a submission or API body.
export async function verifyArtifact({ repo, vault, artifact }: Copy, test: string, index = 0) {
  if (!test.trim() || test.includes('\0') || Buffer.byteLength(test) > 32768) throw Error('INVALID_SUITE')
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'verify-code-'))
  try {
    const tree = join(root, 'input')
    const { base, digest } = artifact
    const version = await restore({ repo, vault, digest, base, destination: tree })
    const beforeDigest = sha256(readPatch({ vault, digest }))
    const startedAt = new Date().toISOString()
    const { exit, signal } = await isolated(tree, '/bin/sh', ['-eu', '-c', test])
    const finishedAt = new Date().toISOString()
    let afterDigest: string
    try {
      const afterVault = join(root, 'after')
      const after = await save({
        repo,
        vault: afterVault,
        tree,
        base,
        paths: version.files.map((f) => f.path),
        source: version.source,
      })
      afterDigest = sha256(readPatch({ vault: afterVault, digest: after.digest }))
    } catch {
      // Missing, newly sensitive or out-of-scope output is never a clean measurement.
      throw Error('UNVERIFIABLE_TREE')
    }
    const result = exit === null ? 'untested' : exit === 0 && beforeDigest === afterDigest ? 'passed' : 'failed'
    const measurement = {
      index,
      command: 'test',
      environment: process.platform + '-' + process.arch + '-offline',
      startedAt,
      finishedAt,
      beforeDigest,
      afterDigest,
      exitCode: exit,
      result,
      untested: exit === null ? ['interrupted'] : [],
    }
    return executionCheck.parse({
      ...measurement,
      report: 'sha256:' + sha256(JSON.stringify({ digest, measurement, signal, suite: sha256(test) })),
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
