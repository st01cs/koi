import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { type Copy, references, sha256, verifyArtifact } from './check.ts'
import { combine, head, matchTarget, save } from './vault.ts'

export const proposalScope = z.strictObject({
  workspace: z.uuid(),
  issue: z.uuid(),
  submissionId: z.uuid(),
  version: z.int().positive(),
  revision: z.int().positive(),
  runId: z.uuid(),
  ref: z.string().regex(/^refs\/heads\/[a-zA-Z0-9][a-zA-Z0-9._/-]{0,180}$/),
})
type Scope = z.infer<typeof proposalScope>

// Produce the exact recoverable combination for review, never a write to the target branch.
export async function propose(copy: Copy, input: Scope, test: string) {
  const identity = proposalScope.parse(input)
  const { repo, vault, artifact } = copy
  const target = head(repo, identity.ref)
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'local-combination-'))
  try {
    const tree = join(root, 'combination')
    const version = combine({ repo, vault, base: artifact.base, digest: artifact.digest, destination: tree }, target)
    if (version.source !== identity.runId) throw Error('SOURCE_MISMATCH')
    const combined = await save({
      repo,
      vault,
      base: target,
      tree,
      source: version.source,
      paths: version.files.map((f) => f.path),
    })
    const check = await verifyArtifact({ repo, vault, artifact: combined }, test)
    if (head(repo, identity.ref) !== target) throw Error('TARGET_CHANGED')
    const plan = {
      ...identity,
      repository: version.repository,
      base: version.base,
      source: version.digest,
      target,
      combination: combined.digest,
      suite: sha256(test),
    }
    const id = sha256(JSON.stringify(plan))
    const clean =
      check.result === 'passed' &&
      check.exitCode === 0 &&
      check.beforeDigest === check.afterDigest &&
      !check.untested.length
    return { id, plan, check, state: clean ? ('awaiting-review' as const) : ('blocked' as const) }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

type Proposal = Awaited<ReturnType<typeof propose>>
type Approval = { proposal: string; reviewId: string; operator: string }

// The trusted supervisor reads fresh authorization from the review authority.
// This tool neither signs approvals nor writes refs. A lost receipt can be read again.
export async function readIntegration(copy: Copy, proposal: Proposal, current: () => Promise<Approval | null>) {
  const { id, plan, check, state } = proposal
  if (
    state !== 'awaiting-review' ||
    check.result !== 'passed' ||
    check.exitCode !== 0 ||
    check.untested.length ||
    check.beforeDigest !== check.afterDigest ||
    check.beforeDigest !== references(copy.vault, plan.combination)[1]?.slice(5) ||
    sha256(JSON.stringify(plan)) !== id ||
    copy.artifact.digest !== plan.source
  )
    throw Error('INVALID_PROPOSAL')
  const approval = await current()
  if (!approval || approval.proposal !== id) throw Error('APPROVAL_REQUIRED')
  const reviewId = z.uuid().parse(approval.reviewId)
  const operator = z.uuid().parse(approval.operator)
  const observed = matchTarget({
    repo: copy.repo,
    vault: copy.vault,
    digest: plan.combination,
    base: plan.target,
    ref: plan.ref,
    repository: plan.repository,
    source: plan.runId,
  })
  return { proposal: id, reviewId, operator, target: plan.target, ...observed }
}
