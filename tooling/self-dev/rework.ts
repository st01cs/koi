import { existsSync, mkdtempSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import { reworkContext } from '../../packages/operations/delivery.ts'
import { restore, save } from './vault.ts'

const id = z.uuid()
const authority = reworkContext.pick({ submissionId: true, reviewId: true, version: true }).extend({
  workspace: id,
  issue: id,
  revision: z.int().positive(),
  connection: id,
  generation: z.int().positive(),
  runId: id,
  source: reworkContext.shape.source.unwrap(),
  base: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  repository: z.string().regex(/^[a-f0-9]{64}$/),
})
type Grant = z.infer<typeof authority>

// Both the private parent and the live permission lookup belong to the supervisor, never to the candidate.
export async function resumeVersion(
  { repo, vault, destination, grant }: { repo: string; vault: string; destination: string; grant: Grant },
  current: () => Grant | null | Promise<Grant | null>,
) {
  const expected = authority.parse(grant)
  const authorize = async () => {
    const active = await current()
    if (!active || JSON.stringify(authority.parse(active)) !== JSON.stringify(expected)) throw Error('RESTORE_REVOKED')
  }
  await authorize()
  if (expected.source.runId === expected.runId) throw Error('SAME_EXECUTION')
  const { base, source } = expected
  const parent = realpathSync(dirname(destination))
  if (resolve(destination) !== destination || parent !== dirname(destination) || existsSync(destination))
    throw Error('FRESH_TREE_REQUIRED')
  const scratch = mkdtempSync(join(parent, '.resume-'))
  try {
    const tree = join(scratch, 'version')
    const restored = await restore({ repo, vault, base, digest: source.digest, destination: tree })
    if (restored.source !== source.runId || restored.repository !== expected.repository) throw Error('WRONG_SOURCE')
    const verified = await save({
      repo,
      vault,
      base,
      source: source.runId,
      paths: restored.files.map((f) => f.path),
      tree,
    })
    if (verified.digest !== source.digest) throw Error('WRONG_CONTENT')
    await authorize()
    if (existsSync(destination)) throw Error('FRESH_TREE_REQUIRED')
    renameSync(tree, destination)
    return { ...expected, digest: verified.digest, files: verified.files.length }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
