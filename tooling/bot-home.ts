import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { Bot, Client, Project } from '../packages/sdk/index.ts'
import type { Home, HomeChange, HomeFile, HomeResult } from '../packages/operations/home.ts'

export async function verify(admin: Client, bot: Bot, self: Client, _project?: Project) {
  const root = `/bots/${bot.id}/home`
  const pull = (client: Client) => client.v2<Home>('GET', root)
  const history = (client: Client, path: string) =>
    client.v2<{ items: HomeFile[] }>('GET', root + '/history?path=' + encodeURIComponent(path))
  const reason = 'B2 sync'
  const push = (client: Client, changes: HomeChange[], key?: string) =>
    client.v2<HomeResult>('POST', root + '/push', { changes, reason }, key)
  const review = (client: Client, proposalId: string, decision = 'approve') =>
    client.v2<HomeResult>('POST', root + '/review', { proposalId, decision })
  const pending = (result: HomeResult) => {
    assert.equal(result.status, 'pending')
    return result.proposalId
  }
  const initial = await pull(self)
  for (const path of ['SOUL.md', 'Memory.md', 'AGENTS.md'])
    assert.ok(initial.items.find((f) => f.path === path)?.content)
  const soul = initial.items.find((f) => f.path === 'SOUL.md')!
  const run = randomUUID()
  const edit = { path: soul.path, baseVersion: soul.version, content: soul.content + '\n# ' + run }
  const key = randomUUID()
  const id = pending(await push(self, [edit], key))
  assert.equal(pending(await push(self, [edit], key)), id)
  const before = await pull(admin)
  assert.deepEqual(
    before.items.find((f) => f.path === soul.path),
    soul,
  )
  assert.deepEqual(before.proposals.find((p) => p.id === id)?.changes, [edit])
  await assert.rejects(review(self, id), { status: 403, code: 'HOME_REVIEW_DENIED' })
  const stale = pending(await push(admin, [{ ...edit, content: 'Stale version' }]))
  assert.equal((await review(admin, id)).status, 'applied')
  await assert.rejects(review(admin, id), { status: 409, code: 'HOME_PROPOSAL_CLOSED' })
  await assert.rejects(review(admin, stale), { status: 409, code: 'HOME_VERSION_CONFLICT' })
  assert.equal((await review(admin, stale, 'reject')).status, 'rejected')
  await assert.rejects(push(self, [edit]), { status: 409, code: 'HOME_VERSION_CONFLICT' })
  const diff = await self.v2<{ items: { conflict: boolean; version: number }[] }>('POST', root + '/diff', {
    changes: [edit],
    reason,
  })
  assert.equal(diff.items[0]?.conflict, true)
  assert.equal(diff.items[0]?.version, soul.version + 1)
  const restore = pending(
    await admin.v2<HomeResult>('POST', root + '/restore', {
      path: soul.path,
      baseVersion: soul.version + 1,
      version: soul.version,
      reason,
    }),
  )
  assert.equal((await pull(self)).items.find((f) => f.path === soul.path)?.content, edit.content)
  await review(admin, restore)
  const revisions = (await history(self, soul.path)).items
  assert.deepEqual(
    revisions.slice(0, 3).map((f) => [f.version, f.content]),
    [
      [soul.version + 2, soul.content],
      [soul.version + 1, edit.content],
      [soul.version, soul.content],
    ],
  )
  assert.equal(revisions[0]?.source, 'restore')
  assert.equal(revisions[1]?.actorId, bot.id)
  assert.equal(revisions[1]?.proposalId, id)
  assert.ok(revisions[1]?.reviewerId)
  assert.equal(revisions[0]?.digest, soul.digest)

  const file = { path: `knowledge/shared/${run}/Notes.md`, baseVersion: 0, content: 'Shared' }
  const other = { ...file, path: `knowledge/shared/${run}/Other.md`, content: 'Independent' }
  await Promise.all([push(admin, [file]), push(self, [other])])
  const race = await Promise.allSettled([
    push(self, [{ ...file, baseVersion: 1, content: 'A' }]),
    push(admin, [{ ...file, baseVersion: 1, content: 'B' }]),
  ])
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(race.find((r) => r.status === 'rejected')?.reason.code, 'HOME_VERSION_CONFLICT')
  assert.equal((await history(self, file.path)).items.length, 2)
  assert.equal((await history(self, other.path)).items[0]?.content, other.content)
  await assert.rejects(push(admin, [{ ...other, baseVersion: 1, content: null }, file]), {
    status: 409,
    code: 'HOME_VERSION_CONFLICT',
  })
  assert.equal((await history(self, other.path)).items.length, 1)
  const restricted = { ...file, path: `knowledge/private/${run}.md`, content: 'Admin only' }
  await push(admin, [restricted])
  assert.equal((await history(admin, restricted.path)).items[0]?.content, restricted.content)
  assert.ok(!(await pull(self)).items.some((f) => f.path === restricted.path))
  const status = await self.v2<{ items: Pick<HomeFile, 'path' | 'version' | 'digest'>[] }>('GET', root + '/status')
  assert.equal(status.items.find((f) => f.path === file.path)?.version, 2)
  assert.ok(status.items.every((f) => f.path !== restricted.path && !('content' in f)))
  for (const path of [
    restricted.path,
    '.koi/meta.md',
    'knowledge/shared/../private/x.md',
    'memory/notes.md',
    'workspace/file.md',
    'agents/x/INSTRUCTIONS.md',
  ]) {
    await assert.rejects(history(self, path), { status: 403, code: 'HOME_PATH_DENIED' })
    await assert.rejects(push(self, [{ ...file, path }]), { status: 403, code: 'HOME_PATH_DENIED' })
  }
  await assert.rejects(push(self, [{ ...edit, content: null }]), { status: 422, code: 'HOME_REQUIRED_FILE' })
  await assert.rejects(push(admin, [{ ...file, content: 'password: ' + run }]), {
    status: 422,
    code: 'HOME_SECRET_FORBIDDEN',
  })
  return { version: revisions[0]!.version, proposalId: id, restoreId: restore }
}
