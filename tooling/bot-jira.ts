import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { execFileSync } from 'node:child_process'
import { connect } from '../apps/mcp/client.ts'
import { setup } from './bot-flow.ts'
import type { AutomationSettings, Bot, Issue, Page, RecordItem } from '../packages/sdk/index.ts'
const { admin, project } = await setup()
const projectId = project.id
const bot = await admin.post<Bot>('/bots', { name: 'Atlas', username: 'atlas', state: 'active' })
const { bot: automation } = await admin.get<AutomationSettings>('/automation/settings?projectId=' + project.id)
assert.equal(automation.role, 'member')
await admin.post('/automations', {
  name: '检查导入静默',
  projectId,
  trigger: 'issue.created',
  action: 'comment',
  value: 'Review queued',
})
const input = {
  source: 'cloud',
  mode: 'csv',
  projectId,
  mapping: { identities: { robot: bot.id }, draftBots: { retired: { name: 'Legacy', username: 'retired' } } },
  csv: 'Issue key,Summary,Status,Assignee,Reporter\nWEB-41,Historical,To Do,robot,retired',
}
await assert.rejects(admin.post('/imports', { ...input, mapping: { identities: { robot: automation.id } } }), {
  code: 'INVALID_IMPORT_IDENTITY',
})
const job = await admin.post<{ id: string }>('/imports', input)
const path = '/imports/' + job.id
await assert.rejects(admin.post(path + '/confirm'), { code: 'DRAFT_BOT_CONFIRMATION_REQUIRED' })
await admin.post(path + '/confirm', { createDraftBots: true })
async function until<T>(read: () => Promise<T | undefined>) {
  for (let i = 0; i < 80; i++) {
    const value = await read()
    if (value) return value
    await delay(250)
  }
  throw new Error('Bot worker timeout')
}
const report = await until(async () => {
  const result = await admin.get<{ status: string; rows: { issueId: string }[]; created: number }>(path)
  if (result.status === 'completed') return result
  assert.notEqual(result.status, 'failed')
})
assert.equal(report.created, 1)
const historical = await admin.get<Issue>('/issues/' + report.rows[0]!.issueId)
assert.equal(historical.assigneeId, bot.id)
const draft = (await admin.get<Page<Bot>>('/bots')).items.find((b) => b.username === 'retired')!
assert.equal(draft.state, 'draft')
assert.equal(draft.role, 'none')
assert.equal((historical.fields.jira as { reporter: { actorId: string } }).reporter.actorId, draft.id)
const live = await admin.post<Issue>('/issues', { projectId, title: 'Live task' })
const comments = async (id: string) => (await admin.get<Page<RecordItem>>('/records?kind=comment&issueId=' + id)).items
const message = await until(async () => (await comments(live.id))[0])
assert.equal(message.actorId, automation.id)
assert.equal(message.managedActor, 'automation')
assert.equal((await comments(historical.id)).length, 0)
assert.equal((await comments(live.id)).length, 1)
const history = await admin.get<Page<{ issueId: string }>>('/automations/history')
assert.deepEqual(
  history.items.map((row) => row.issueId),
  [live.id],
)
const env = {
  ...process.env,
  API_URL: admin.baseUrl,
  WORKSPACE_ID: admin.workspace,
  API_TOKEN: admin.token,
  KOI_API_VERSION: 'v2',
}
assert.deepEqual(
  JSON.parse(
    execFileSync(process.execPath, ['dist/cli.js', 'automation', 'history', '--json'], { encoding: 'utf8', env }),
  ),
  history,
)
const mcp = await connect(env, undefined, true)
try {
  const result = await mcp.callTool({ name: 'automation_history', arguments: {} })
  assert.deepEqual(result.structuredContent, history)
} finally {
  await mcp.close()
}
console.log(
  JSON.stringify({
    slice: 'B1/B7',
    mapped: bot.id,
    draft: draft.id,
    automation: message.actorId,
    historicalEffects: 0,
    ruleActions: 1,
  }),
)
