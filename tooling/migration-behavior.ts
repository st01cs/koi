import { setTimeout as pause } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { fixture, baseUrl } from './fixture.ts'
import { pool, env } from '../apps/api/config.ts'
import { transaction, scope } from '../apps/api/session.ts'
import type { Issue, Page, Actor, RecordItem } from '../packages/sdk/index.ts'
assert([baseUrl, env('DATABASE_URL')].every((u) => ['127.0.0.1', 'localhost'].includes(new URL(u).hostname)))
const f = await fixture('Migration guard', 'JRA')
const {
  admin,
  project: { id: projectId },
} = f
const bot = await f.agent('Mapped bot')
const original = await admin.post<Issue>('/issues', { projectId, title: 'Existing' })
const actors = () => admin.get<Page<Actor>>('/actors').then((p) => p.items.map((a) => a.id))
const before = await actors()
for (const trigger of ['issue.created', 'issue.assigned', 'issue.updated']) {
  await admin.post('/automations', {
    name: 'Rule ' + trigger,
    projectId,
    trigger,
    action: 'comment',
    value: 'Rule ' + trigger,
  })
}
const input = {
  source: 'cloud',
  mode: 'csv',
  projectId,
  mapping: { identities: { robot: bot.actor.id } },
  csv: 'Issue key,Issue url,Summary,Status,Assignee,Reporter,Comment\nJRA-1,https://source.example.test/browse/JRA-1,Historical,To Do,robot,retired,Imported discussion',
}
const job = await admin.post<{ id: string }>('/imports', input)
const path = '/imports/' + job.id
await admin.post(path + '/confirm')
async function wait<T>(action: () => Promise<T | undefined>) {
  for (let i = 0; i < 60; i++) {
    const r = await action()
    if (r !== undefined) return r
    await pause(500)
  }
  throw Error('worker timeout')
}
const result = await wait(async () => {
  const report = await admin.get<{ status: string; rows: { issueId: string }[]; created: number }>(path)
  if (report.status === 'completed') return report
})
assert.equal(result.created, 1)
const id = result.rows[0]!.issueId
const issue = await admin.get<Issue>('/issues/' + id)
assert.equal(issue.key, 'JRA-2')
assert.equal(issue.assigneeId, bot.actor.id)
const jira = issue.fields.jira as {
  key: string
  url: string
  reporter: { actorId: string | null; name: string }
  automation: boolean
}
assert.equal(jira.key, original.key)
assert.equal(jira.url, 'https://source.example.test/browse/JRA-1')
assert.equal(jira.reporter.name, 'retired')
assert.equal(jira.reporter.actorId, null)
assert.equal(jira.automation, false)
assert.deepEqual(await actors(), before)
assert.deepEqual(await admin.get('/issues/' + original.id), original)
console.log(
  JSON.stringify({
    ac: 'AC-15',
    collision: original.key,
    assigned: issue.key,
    sourceUrl: jira.url,
    unknownReporter: jira.reporter.name,
    newPrincipals: 0,
    confirmedBotMapped: true,
  }),
)
async function counts() {
  return transaction(async (db) => {
    await scope(db, f.workspace.id, f.owner.actor.id)
    return (
      await db.query(
        `select
    (select count(*)::int from audit where action='import.completed') as summary,
    (select count(*)::int from au_jobs) as jobs,
    (select count(*)::int from au_deliveries) as deliveries,
    (select count(*)::int from records where kind='notification') as notifications,
    (select count(*)::int from runs) as runs,
    (select count(*)::int from au_history) as rules,
    (select count(*)::int from events where issue_id=$1) as events`,
        [id],
      )
    ).rows[0]
  })
}
const stats = await counts()
assert.deepEqual(stats, { summary: 1, jobs: 0, deliveries: 0, notifications: 0, runs: 0, rules: 0, events: 0 })
const comments = async () => (await admin.get<Page<RecordItem>>('/records?kind=comment&issueId=' + id)).items
assert.equal((await comments()).length, 1)
await admin.post(path + '/enable')
await admin.patch('/issues/' + id, { priority: 'High' })
await wait(async () => (await comments()).find((c) => c.data.body === 'Rule issue.updated'))
assert.equal((await comments()).length, 2)
assert.equal((await counts()).rules, 1)
console.log(
  JSON.stringify({
    ac: 'AC-17',
    history: stats,
    afterEnable: 'one new edit fired one comment rule; no replay',
    externalTargets: 0,
  }),
)
await pool.end()
