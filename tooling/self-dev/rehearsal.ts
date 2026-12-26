import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Job } from '../../apps/runner/lease.ts'
import type { AssignmentStatus } from '../../packages/operations/activity.ts'
import { checkHistory, independentCheck } from '../../packages/operations/evidence.ts'
import type { Client, Issue, RecordItem, Run } from '../../packages/sdk/index.ts'
import { references, verifyArtifact } from './check.ts'
import { handoff } from './handoff.ts'
import { propose } from './proposal.ts'
import { resumeVersion } from './rework.ts'
import { type Manifest, save } from './vault.ts'

function result(record: RecordItem) {
  const criteria = record.data.criteria
  assert(Array.isArray(criteria) && criteria.length === 1)
  return criteria[0].result
}

type SyntheticDevice = {
  workspace: string
  issue: Issue
  admin: Client
  execute: (job: Job, action: 'heartbeat' | 'submit' | 'finish', body: object) => Promise<unknown>
  enableRestore: () => void
  waitForJob: () => Promise<Job>
  pickup: () => Promise<Job | null>
  waitForRefusal: () => Promise<AssignmentStatus>
}

// Only called by the isolated verify driver, with its own PostgreSQL, principals and temporary repository.
export async function rehearse({
  workspace,
  issue,
  admin,
  execute,
  enableRestore,
  waitForJob,
  pickup,
  waitForRefusal,
}: SyntheticDevice) {
  const root = mkdtempSync(join(realpathSync(process.cwd()), 'code-rehearsal-'))
  const repo = join(root, 'origin'),
    vault = join(root, 'private'),
    tree = join(root, 'v1')
  const git = (...args: string[]) =>
    execFileSync(
      '/usr/bin/git',
      ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Synthetic', '-c', 'user.email=test@example.invalid', ...args],
      {
        cwd: repo,
        env: {
          PATH: '/bin:/usr/bin',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_ALLOW_PROTOCOL: '',
        },
      },
    )
      .toString()
      .trim()
  try {
    mkdirSync(repo)
    git('init', '-q', '--template=', '-b', 'target')
    writeFileSync(join(repo, 'title'), 'baseline')
    git('add', '.')
    git('commit', '-qm', 'base')
    const base = git('rev-parse', 'HEAD')
    const paths = ['title', 'detail']
    const test = 'test "$(cat title)" = verified && test "$(cat detail)" = preserved'
    const submit = async (job: Job, artifact: Manifest) => {
      const check = await verifyArtifact({ repo, vault, artifact }, test)
      const summary = 'Synthetic change for review'
      const record = (await execute(job, 'submit', {
        summary,
        artifacts: references(vault, artifact.digest),
        checks: [check],
      })) as RecordItem
      await execute(job, 'finish', { summary })
      return record
    }
    const first = await waitForJob()
    assert.equal(first.issue.id, issue.id)
    mkdirSync(tree)
    writeFileSync(join(tree, 'title'), 'draft')
    writeFileSync(join(tree, 'detail'), 'preserved')
    const v1 = await save({ repo, vault, tree, base, paths, source: first.run.id })
    const one = await submit(first, v1)
    assert.equal(one.data.version, 1)
    assert.equal(result(one), 'failed')
    const review = await admin.post<RecordItem>(`/submissions/${one.id}/review`, {
      decision: 'changes',
      comment: 'Use verified as title; keep the added detail.',
    })
    rmSync(tree, { recursive: true })
    writeFileSync(join(repo, 'target-only'), 'advanced')
    git('add', '.')
    git('commit', '-qm', 'advance independent target')
    const blocked = await waitForRefusal()
    assert.equal(await pickup(), null)
    enableRestore()
    const next = await waitForJob()
    assert.equal(next.issue.id, issue.id)
    assert.notEqual(first.run.id, next.run.id)
    const returned = next.rework
    assert(returned?.source)
    assert.equal(returned.submissionId, one.id)
    assert.equal(returned.reviewId, review.id)
    assert.deepEqual(returned.source, { runId: first.run.id, digest: v1.digest })
    const destination = join(root, next.run.id)
    async function active() {
      await execute(next, 'heartbeat', {})
      const current = await admin.get<Run>(`/runs/${next.run.id}`)
      assert(current.status === 'running' && current.issueId === issue.id && current.revision === issue.revision)
      return {
        workspace,
        issue: issue.id,
        revision: current.revision,
        submissionId: returned!.submissionId,
        reviewId: returned!.reviewId,
        version: returned!.version,
        runId: current.id,
        connection: String(current.data?.bindingId),
        generation: Number(current.data?.bindingGeneration),
        source: returned!.source!,
        base,
        repository: v1.repository,
      }
    }
    const grant = await active()
    const ready = await resumeVersion({ repo, vault, destination, grant }, active)
    assert.equal(readFileSync(join(destination, 'title'), 'utf8'), 'draft')
    assert.equal(readFileSync(join(destination, 'detail'), 'utf8'), 'preserved')
    writeFileSync(join(destination, 'title'), 'verified')
    const v2 = await save({ repo, vault, tree: destination, base, paths, source: next.run.id })
    const two = await submit(next, v2)
    assert.equal(two.data.previousId, one.id)
    assert.equal(two.data.version, 2)
    assert.equal(result(two), 'pending')
    const copy = { repo, vault, artifact: v2 }
    const identity = { submissionId: two.id, version: 2, revision: issue.revision, runId: next.run.id }
    const check = independentCheck.parse({
      ...identity,
      protectedDigest: v2.digest,
      ...(await verifyArtifact(copy, test)),
    })
    const verified = await admin.post<RecordItem>(`/submissions/${two.id}/verify`, {
      index: 0,
      result: 'passed',
      check,
    })
    assert.equal(verified.data.result, 'passed')
    const history = await admin.get<{ items: RecordItem[] }>(`/records?kind=submission&issueId=${issue.id}`)
    assert.deepEqual(
      history.items.map((s) => result(s)),
      ['passed', 'failed'],
    )
    assert.equal(history.items[0]?.data.status, 'open')
    const received = await handoff(copy, join(root, 'reviewer'))
    const plan = await propose(
      copy,
      { ...identity, workspace, issue: issue.id, ref: 'refs/heads/target' },
      test + ' && test "$(cat target-only)" = advanced',
    )
    assert.equal(plan.state, 'awaiting-review')
    assert.equal(git('rev-parse', 'HEAD'), plan.plan.target)
    assert.equal(git('show', 'HEAD:title'), 'baseline')
    const attempts = history.items
      .slice()
      .reverse()
      .flatMap((s) => checkHistory.parse(s.data.checkHistory))
    const outcomes = attempts.map((a) => a.outcome)
    assert.deepEqual(outcomes, ['failed', 'pending', 'passed'])
    assert.equal(attempts[2]?.actorId, verified.actorId)
    assert.equal(attempts[2]?.report, check.report)
    assert.equal(ready.digest, v1.digest)
    assert.equal(received.digest, v2.digest)
    console.log(
      JSON.stringify({
        scenario: 'self-development',
        synthetic: true,
        versions: [one.data.version, two.data.version],
        blocked: blocked.reason,
        restored: ready.digest === v1.digest,
        history: outcomes,
        receipt: received.digest === v2.digest,
        proposal: plan.id,
        merged: false,
      }),
    )
    return two.id
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
