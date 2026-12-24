import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { afterEach, expect, it, vi } from 'vitest'
import * as bots from '../../apps/api/bots/identity.ts'
import { context, type Register } from '../../apps/api/core.ts'
import { register, tick } from './index.ts'
import { apiTicket, attributionConflict, botMapping, csvTickets, mapping, type Ticket } from './model.ts'

const admin = randomUUID(),
  human = randomUUID(),
  bot = randomUUID(),
  projectId = randomUUID()
const draft = { name: 'Build service', username: 'build-service' }
const options = {
  botModel: true,
  url: '',
  statuses: ['To Do'],
  mapping: botMapping.parse({ identities: { person: human, service: bot }, draftBots: { build: draft } }),
}
const csv = `Issue key,Summary,Assignee,Assignee id,Reporter,Reporter id,Comment
ABC-1,Same name,Sam,build,Sam,person,2024-06-02;build;done`

function client(query: (sql: string, values: unknown[]) => unknown) {
  return context(
    { query } as PoolClient,
    { id: admin, name: 'Admin', type: 'human', status: 'active', role: 'admin', capabilities: [] },
    { id: randomUUID(), name: 'Test', role: 'admin', botModel: true },
  )
}
const routes = new Map<string, Parameters<Register>[2]>()
register((method, path, f) => routes.set(method + path, f))
const preview = routes.get('POST/imports')!
const confirm = routes.get('POST/imports/:id/confirm')!
afterEach(() => vi.restoreAllMocks())

it('separates Jira source IDs from names and keeps CSV comment IDs stable after attribution', async () => {
  const [before] = await Array.fromAsync(csvTickets(csv, options))
  expect(before).toMatchObject({
    reporter: { name: 'Sam', id: 'person', actorId: human },
    assignee: { name: 'Sam', id: 'build', actorId: null, draft: true },
    records: [{ data: { author: { id: 'build', actorId: null, draft: true } } }],
  })
  const [after] = await Array.fromAsync(
    csvTickets(csv, { ...options, mapping: botMapping.parse({ identities: { build: bot } }) }),
  )
  expect(after?.records[0]?.id).toBe(before?.records[0]?.id)
  expect(after?.records[0]?.data.author?.actorId).toBe(bot)
})

it.each(['accountId', 'key'])(
  'uses Jira %s for authors but never infers an actor from display name or a deleted account',
  (key) => {
    const service = { [key]: 'service', displayName: 'Sam' }
    const deleted = { ...service, active: false }
    const ticket = apiTicket(
      {
        key: 'ABC-2',
        fields: {
          summary: 'History',
          reporter: { displayName: 'person' },
          assignee: service,
          comment: {
            comments: [
              { author: deleted, body: 'old' },
              { author: service, body: 'new' },
            ],
          },
          worklog: { worklogs: [{ author: service }] },
          attachment: [{ id: '4', filename: 'file', author: service }],
        },
        changelog: { histories: [{ author: deleted, items: [{ field: 'status' }] }] },
      },
      {},
      options,
    )
    expect(ticket.reporter).toMatchObject({ name: 'person', actorId: null })
    expect(ticket.assignee).toMatchObject({ id: 'service', name: 'Sam', actorId: bot })
    expect(ticket.records.map((r) => r.data.author?.actorId)).toEqual([null, bot, null, bot])
    expect(ticket.files[0]?.author?.actorId).toBe(bot)
  },
)

it('rejects grants, conflicting proposals and v1 draft creation', () => {
  const draftBots = { build: draft }
  expect(mapping.safeParse({ draftBots }).success).toBe(false)
  expect(botMapping.safeParse({ draftBots, identities: { build: bot } }).success).toBe(false)
  expect(botMapping.safeParse({ draftBots: { build: { ...draft, state: 'active', role: 'member' } } }).success).toBe(
    false,
  )
})

it('allows the first confirmed attribution but detects removed or rebound source IDs on reimport', async () => {
  const [unmapped] = await Array.fromAsync(csvTickets(csv, { ...options, mapping: botMapping.parse({}) }))
  const [original] = await Array.fromAsync(csvTickets(csv, options))
  const [rebound] = await Array.fromAsync(
    csvTickets(csv, { ...options, mapping: botMapping.parse({ identities: { person: bot } }) }),
  )
  expect(attributionConflict(unmapped!, original!)).toBe(false)
  expect(attributionConflict(original!, original!)).toBe(false)
  expect(attributionConflict(original!, unmapped!)).toBe(true)
  expect(attributionConflict(original!, rebound!)).toBe(true)
})

it('only polls v2 jobs for the requesting human admin and stops when access was revoked', async () => {
  const id = randomUUID()
  const query = vi.fn((sql: string, values: unknown[]) => {
    if (sql.startsWith('select j.*')) {
      expect(sql).toContain('j.actor_id=$1')
      expect(values).toEqual([admin])
      return { rows: [{ id, actor_id: admin, project_id: projectId }] }
    }
    return { rows: [], rowCount: 0 }
  })
  const c = client(query)
  c.actor.type = 'bot'
  await tick(c)
  expect(query).not.toHaveBeenCalled()
  c.actor.type = 'human'
  await tick(c)
  expect(query).toHaveBeenCalledWith(expect.stringContaining("type='human'"), [admin, projectId])
  expect(query).toHaveBeenCalledWith(expect.stringContaining('update jira_jobs'), [
    id,
    0,
    'Import administrator access revoked',
  ])
})

it.each([
  [],
  [{ type: 'agent', status: 'active' }],
  [{ type: 'bot', kind: 'automation', state: 'active', status: 'active' }],
  [{ type: 'bot', kind: 'ordinary', state: 'archived', status: 'suspended' }],
])('rejects non-business targets before staging', async (...rows) => {
  const c = client((sql) => (sql.includes('from projects') ? { rows: [{ id: projectId }] } : { rows }))
  c.body = { csv, projectId, source: 'cloud', mode: 'csv', mapping: { identities: { person: bot } } }
  await expect(preview(c)).rejects.toMatchObject({ status: 422, code: 'INVALID_IMPORT_IDENTITY' })
})

it('confirms one silent draft per Jira ID, keeps it historical and never assigns work to it', async () => {
  const created = randomUUID(),
    id = randomUUID()
  const job = {
    id,
    options: {} as unknown,
    actor_id: admin,
    project_id: projectId,
    mode: 'csv',
    phase: 'write',
    status: 'reading',
  }
  let staged!: Ticket
  let revoked = false
  let writtenAuthor: unknown
  let rowStatus: unknown
  const effects: unknown[] = []
  const c = client((sql, params) => {
    if (sql.includes('select * from projects')) return { rows: [{ id: projectId, statuses: options.statuses }] }
    if (sql.startsWith('insert into jira_jobs')) {
      job.options = params[5]
      return { rows: [job] }
    }
    if (sql.startsWith('insert into jira_rows')) staged = JSON.parse(String(params[1]))[0].ticket
    if (sql.startsWith("update jira_jobs set status='preview'")) job.status = 'preview'
    if (sql.startsWith('select j.*')) return { rows: [job] }
    if (sql.includes('from members m'))
      return {
        rows: [
          { actor_id: human, type: 'human', status: revoked ? 'suspended' : 'active' },
          { actor_id: bot, type: 'bot', kind: 'ordinary', state: 'active', status: 'active' },
        ],
      }
    if (sql.startsWith('select r.ordinal,r.ticket')) return { rows: [{ ordinal: 1, ticket: structuredClone(staged) }] }
    if (sql.includes('set ticket=u.ticket')) staged = JSON.parse(String(params[1]))[0].ticket
    if (sql.startsWith('update jira_jobs set status=$2')) job.status = String(params[1])
    if (sql.startsWith('select j.id')) return { rows: [{ id, status: job.status }] }
    if (sql.startsWith('select * from jira_rows')) return { rows: [{ ordinal: 1, ticket: staged, status: 'create' }] }
    if (sql.startsWith('insert into events')) effects.push(params[0])
    if (sql.startsWith('select i.*')) return { rows: [{ project_id: projectId }] }
    if (sql.startsWith('insert into records')) return { rows: [{ id: randomUUID() }] }
    if (sql.startsWith('update records set created_at')) writtenAuthor = params[2]
    if (sql.startsWith('update jira_rows set status=$3')) rowStatus = params[2]
    return { rows: [], rowCount: 1 }
  })
  const create = vi.spyOn(bots, 'createBot').mockImplementation(async (ctx, input) => {
    expect(input).toEqual({ ...draft, state: 'draft' })
    await ctx.event('bot.created')
    return {
      ...draft,
      id: created,
      state: 'draft',
      role: 'member',
      maintainerIds: [admin],
      kind: 'ordinary',
      description: '',
      version: 1,
      template: 'blank',
    }
  })
  const change = vi.spyOn(bots, 'changeBot').mockImplementation(async (ctx) => {
    await ctx.event('bot.updated')
    return {
      ...draft,
      id: created,
      state: 'draft',
      role: 'none',
      maintainerIds: [admin],
      kind: 'ordinary',
      description: '',
      version: 2,
      template: 'blank',
    }
  })
  c.body = { csv, projectId, source: 'cloud', mode: 'csv', mapping: options.mapping }
  await expect(preview(c)).resolves.toMatchObject({ status: 'preview' })
  expect(create).not.toHaveBeenCalled()
  expect(staged.assignee).toMatchObject({ actorId: null, draft: true })
  c.params = { id }
  c.body = {}
  await expect(confirm(c)).rejects.toMatchObject({ code: 'DRAFT_BOT_CONFIRMATION_REQUIRED' })
  c.body = { createDraftBots: true }
  revoked = true
  await expect(confirm(c)).rejects.toMatchObject({ code: 'INVALID_IMPORT_IDENTITY' })
  expect(create).not.toHaveBeenCalled()
  revoked = false
  await expect(confirm(c)).resolves.toMatchObject({ status: 'running' })
  await expect(confirm(c)).rejects.toMatchObject({ code: 'INVALID_IMPORT_STATE' })
  expect(create).toHaveBeenCalledTimes(1)
  expect(change).toHaveBeenCalledWith(
    expect.objectContaining({ params: { id: created }, body: { version: 1, role: 'none' } }),
  )
  expect(staged.records[0]?.data.author).toEqual({ id: 'build', name: 'build', actorId: created, draft: true })
  c.create = vi.fn(async () => ({ id: randomUUID(), key: 'ABC-1', version: 1 }) as Awaited<ReturnType<typeof c.create>>)
  await tick(c)
  expect(rowStatus).toBe('created')
  expect(writtenAuthor).toBe(created)
  expect(c.create).toHaveBeenCalledWith(
    expect.objectContaining({
      assigneeId: null,
      fields: {
        jira: expect.objectContaining({
          automation: false,
          assignee: { id: 'build', name: 'Sam', actorId: created, draft: true },
        }),
      },
    }),
  )
  expect(effects).toEqual(['import.confirm'])
  expect(c.migrating).toBe(false)
})
