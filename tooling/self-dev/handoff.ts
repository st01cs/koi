import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Manifest, reviewBytes as pageSize, readPatch, restore, save } from './vault.ts'

type Copy = { repo: string; vault: string; artifact: Manifest }

// The patch stays on this device. Page offsets count bytes, not UTF-16 code units.
export function reviewPage({ vault, artifact }: { vault: string; artifact: Manifest }, page: number) {
  const patch = readPatch({ vault, digest: artifact.digest })
  if (!Number.isSafeInteger(page) || page < 0 || page * pageSize >= patch.length) throw Error('PAGE_OUTSIDE_PATCH')
  return {
    digest: artifact.digest,
    total: Math.ceil(patch.length / pageSize),
    bytes: patch.subarray(page * pageSize, (page + 1) * pageSize),
  }
}

async function recover({ repo, vault, artifact }: Copy, receive?: string) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'local-receipt-'))
  try {
    const tree = join(root, 'copy')
    const { base, digest } = artifact
    const verified = await restore({ repo, vault, digest, base, destination: tree })
    const result = await save({
      repo,
      vault: receive ?? vault,
      source: verified.source,
      base,
      paths: verified.files.map((f) => f.path),
      tree,
    })
    if (result.digest !== digest) throw Error('RECOVERY_MISMATCH')
    return result
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

// The receiver's content-addressed copy is the receipt. Replay checks it rather than reapplying a patch.
export async function handoff(copy: Copy, receiver: string, reviewed?: string) {
  const bytes = readPatch({ vault: copy.vault, digest: copy.artifact.digest }).length
  if (bytes > pageSize && reviewed !== copy.artifact.digest) throw Error('REVIEW_REQUIRED')
  const received = await recover(copy, receiver)
  if (realpathSync(receiver) === realpathSync(copy.vault)) throw Error('RECEIVER_REQUIRED')
  return { digest: received.digest, source: received.source, repository: received.repository }
}

type Protection = {
  finishedAt: number
  outcome: 'success' | 'failed' | 'cancelled' | 'interrupted'
  active: boolean
  pinned: boolean
  referenced: boolean
}
export async function previewCleanup(copy: Copy, receiver: string, state: Protection, now = Date.now()) {
  const expires = state.finishedAt + (state.outcome === 'success' ? 1 : 7) * 86400000
  if (
    !Number.isSafeInteger(state.finishedAt) ||
    state.finishedAt < 0 ||
    !Number.isSafeInteger(now) ||
    now < expires ||
    state.pinned !== false ||
    state.active !== false ||
    state.referenced !== false
  )
    return 'retain'
  try {
    if (realpathSync(receiver) === realpathSync(copy.vault)) return 'retain'
    const verified = await recover({ ...copy, vault: receiver })
    return verified.digest === copy.artifact.digest ? 'eligible' : 'retain'
  } catch {
    return 'retain'
  }
}
