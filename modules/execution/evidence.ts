import type { z } from 'zod'
import { type Context, fail } from '../../apps/api/core.ts'
import type { RecordItem, Run } from '../../packages/contracts/index.ts'
import type { CheckHistory, ExecutionCheck, independentCheck } from '../../packages/operations/evidence.ts'

type Attempt = CheckHistory[number]
export type Criterion = { index: number; criterion: string; result: string; verificationId?: string }

function outcome(check: ExecutionCheck, digest: string, independent: boolean) {
  if (check.beforeDigest !== check.afterDigest) return { outcome: 'pending', reason: 'drift' } as const
  if (check.beforeDigest !== digest) return { outcome: 'pending', reason: 'version' } as const
  if (check.exitCode !== null && check.exitCode !== 0) return { outcome: 'failed', reason: 'exit' } as const
  if (check.result === 'failed') return { outcome: 'failed', reason: 'failed' } as const
  if (check.exitCode === null || check.result === 'untested' || check.untested.length)
    return { outcome: 'pending', reason: 'incomplete' } as const
  return independent
    ? ({ outcome: 'passed', reason: 'verified' } as const)
    : ({ outcome: 'pending', reason: 'self-report' } as const)
}

function artifactDigest(artifacts: string[], prefix: 'diff:' | 'protected:') {
  const refs = artifacts.filter((ref) => ref.startsWith(prefix))
  if (refs.length !== 1 || !/^[0-9a-f]{64}$/.test(refs[0]!.slice(prefix.length))) fail(400, 'INVALID_CODE_ARTIFACT')
  return refs[0]!.slice(prefix.length)
}

export function hasCodeArtifact(artifacts: string[]) {
  return artifacts.some((ref) => ref.startsWith('diff:') || ref.startsWith('protected:'))
}

export function submittedChecks(run: Run, artifacts: string[], checks: ExecutionCheck[], criteria: Criterion[]) {
  if (!checks.length && !hasCodeArtifact(artifacts)) return {}
  const codeDigest = artifactDigest(artifacts, 'diff:')
  // Older desktop submissions have a diff but no protected copy. They can be
  // reviewed, but cannot supply an independently verified restore identity.
  const protectedDigest =
    checks.length || artifacts.some((ref) => ref.startsWith('protected:'))
      ? artifactDigest(artifacts, 'protected:')
      : undefined
  if (!criteria.length) criteria.push({ index: 0, criterion: 'Code verification', result: 'pending' })
  const seen = new Set<number>()
  const checkHistory = checks.map((check): Attempt => {
    const criterion = criteria[check.index]
    if (!criterion || seen.has(check.index)) fail(400, 'INVALID_CRITERION')
    seen.add(check.index)
    const verdict = outcome(check, codeDigest, false)
    criterion.result = verdict.outcome
    return { ...check, ...verdict, source: 'executor', actorId: run.actorId }
  })
  return { codeDigest, protectedDigest, checkHistory }
}

export async function independentAttempt(
  c: Context,
  record: RecordItem,
  check: z.infer<typeof independentCheck>,
): Promise<Attempt> {
  const { submissionId, version, revision, runId, protectedDigest, ...measurement } = check
  const { data } = record
  if (submissionId !== record.id || version !== data.version || revision !== data.revision || runId !== data.runId)
    fail(409, 'CHECK_VERSION_CHANGED')
  if (protectedDigest !== data.protectedDigest || check.beforeDigest !== data.codeDigest)
    fail(409, 'CHECK_CONTENT_CHANGED')
  if (Date.parse(check.startedAt) < Date.parse(record.createdAt) || Date.parse(check.finishedAt) > Date.now())
    fail(409, 'CHECK_TIME_INVALID')
  const replay = await c.db.query(
    `select from records where issue_id=$1 and kind='submission' and data->'checkHistory' @> $2::jsonb limit 1`,
    [record.issueId, JSON.stringify([{ report: check.report }])],
  )
  if (replay.rowCount) fail(409, 'CHECK_ALREADY_RECORDED')
  return { ...measurement, ...outcome(check, data.codeDigest, true), source: 'reviewer', actorId: c.actor.id }
}
