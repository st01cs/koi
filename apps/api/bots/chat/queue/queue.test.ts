import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { afterAll, expect, test } from 'vitest'
import type { ChatAgent, ChatFeed, ChatJob } from '../../../../../packages/operations/chat.ts'
import { type Context, context, type Json, type Register } from '../../../core.ts'
import { register as dispatch } from '../../dispatch/index.ts'
import { device, registerDevices } from '../../routing/devices.ts'
import { registerOnboarding } from '../../routing/onboarding.ts'
import { register } from '../index.ts'

const database = process.env.DATABASE_URL
const local = database && ['localhost', '127.0.0.1'].includes(new URL(database).hostname)
const pool = new Pool({ connectionString: database })
afterAll(() => pool.end())
const handlers = new Map<string, (c: Context) => Promise<unknown>>()
const add: Register = (method, path, fn) => handlers.set(`${method} ${path}`, fn)
register(add)
registerDevices(add)
registerOnboarding(add)
dispatch(add)

async function fixture() {
  const db = await pool.connect()
  const close = async () => {
    await db.query('rollback')
    db.release()
  }
  try {
    await db.query('begin')
    const space = randomUUID(),
      human = randomUUID(),
      botId = randomUUID()
    await db.query(`select set_config('app.workspace_id',$1,true),set_config('app.actor_id',$2,true)`, [space, human])
    await db.query(`insert into spaces(id,name,bot_model) values(tenant(),'Synthetic chat',true)`)
    await db.query(
      `insert into members(actor_id,name,type,role) values(principal(),'Owner','human','admin'),($1,'Bot','bot','member')`,
      [botId],
    )
    await db.query(`insert into bots(actor_id,state) values($1,'active')`, [botId])
    const c = context(
      db,
      { id: human, type: 'human', status: 'active', role: 'admin', name: 'Owner', capabilities: [] },
      { id: space, name: 'Synthetic chat', role: 'admin', botModel: true },
    )
    c.params = { botId }
    async function call<T = unknown>(route: string, body: Json = {}) {
      await db.query(`select set_config('app.actor_id',$1,true)`, [human])
      c.body = body
      return (await handlers.get(route)!(c)) as T
    }
    const { id: runnerId, pairCode } = await call<{ id: string; pairCode: string }>('POST /devices', {
      name: 'Synthetic',
      purpose: 'personal',
      trust: 1,
    })
    const pair = await device(db, space, runnerId, 'pair', { pairCode })
    if (!('credential' in pair)) throw Error('Expected a paired device')
    const profile = {
      key: 'codex-default',
      name: 'Synthetic',
      engine: 'codex',
      fingerprint: 'synthetic',
      auth: 'local',
      status: 'ready',
    }
    const report = async (input: Json = {}) => {
      const value = await device(db, space, runnerId, 'report', {
        credential: pair.credential,
        accepting: true,
        isolated: true,
        engines: ['codex'],
        profiles: [profile],
        approvedAgents: c.params.agentId ? [c.params.agentId] : [],
        approved: [],
        modes: ['scratch'],
        slots: 1,
        tools: [],
        os: 'test',
        arch: 'test',
        ...input,
      })
      expect((await db.query('select principal() as actor')).rows[0].actor).toBeNull()
      return (value as { chat: ChatJob | null }).chat
    }
    await report()
    await call('POST /bots/:botId/runners', { runnerId })
    const { agentId } = await call<{ agentId: string }>('POST /bots/:botId/onboarding', {
      runnerId,
      profile: profile.key,
      fingerprint: profile.fingerprint,
      consent: true,
    })
    c.params.agentId = agentId
    expect(await report()).toBeNull()
    c.params.conversationId = (await call<{ id: string }>('POST /conversations', { participantIds: [botId] })).id
    const send = (text: string, run = false) =>
      call<{ id: string; jobId: string }>('POST /conversations/:conversationId/messages', { text, run })
    const read = () => call<ChatFeed>('GET /conversations/:conversationId/messages')
    return { db, c, botId, agentId, runnerId, profile, call, report, send, read, close }
  } catch (e) {
    await close()
    throw e
  }
}

test.skipIf(!local)(
  'only the opted-in message reaches a Runner, and duplicate reports yield one Bot reply',
  async () => {
    const { db, send, report, read, agentId, botId, close } = await fixture()
    try {
      await send('private history')
      expect(await report()).toBeNull()
      const source = await send('one prompt', true)
      expect(await report({ accepting: false })).toBeNull()
      const job = await report()
      expect(job).toMatchObject({ id: source.jobId, prompt: 'one prompt', botId, agentId, test: false })
      expect(JSON.stringify(job)).not.toContain('private history')
      expect(await report()).toBeNull()
      const chatResult = { id: source.jobId, text: 'synthetic answer' }
      await report({ chatResult, accepting: false })
      await report({ chatResult })
      const { items } = await read()
      expect(items).toHaveLength(3)
      expect(items[1]).toMatchObject({ jobStatus: 'passed' })
      expect(items[2]).toMatchObject({ text: chatResult.text, actorId: botId, replyTo: source.id, wakeIds: [] })
      expect((await db.query(`select from routing_devices where report ? 'chatResult'`)).rowCount).toBe(0)
      expect((await db.query('select from issues')).rowCount).toBe(0)
    } finally {
      await close()
    }
  },
)

test.skipIf(!local)('edits, changed grants and revoked local approval fence both queued and late results', async () => {
  const { c, report, call, send, read, close } = await fixture()
  try {
    c.params.messageId = (await send('do not run', true)).id
    await call('PATCH /conversations/:conversationId/messages/:messageId', {
      action: 'edit',
      text: 'not approved',
      version: 1,
    })
    expect(await report()).toBeNull()
    await send('isolation required', true)
    expect(await report({ isolated: false })).toBeNull()
    await report()
    const { jobId: id } = await send('authorized once', true)
    expect(await report()).toMatchObject({ id })
    await report({ approvedAgents: [], chatResult: { id, text: 'stale answer' } })
    await report({ chatResult: { id, text: 'replayed answer' } })
    const { items } = await read()
    expect(items.map((m) => m.jobStatus)).toEqual(['failed', 'failed', 'failed'])
  } finally {
    await close()
  }
})

test.skipIf(!local)(
  'an attached Agent is untested until explicit confirmation and a matching test response',
  async () => {
    const { call, report, profile, read, close } = await fixture()
    try {
      const path = '/bots/:botId/onboarding/:agentId/test'
      expect(await call('GET ' + path)).toEqual({ id: null, status: 'untested' })
      await expect(call('POST ' + path, {})).rejects.toThrow()
      expect(await report()).toBeNull()
      const { id } = await call<{ id: string }>('POST ' + path, { confirm: true })
      expect(await report()).toMatchObject({ id, test: true, prompt: expect.stringContaining('exactly OK') })
      expect(await call('GET ' + path)).toEqual({ id, status: 'running' })
      await report({ chatResult: { id, text: 'OK' } })
      expect(await call('GET ' + path)).toEqual({ id, status: 'passed' })
      expect((await read()).items).toHaveLength(0)
      await report({ profiles: [{ ...profile, fingerprint: 'different-account' }] })
      expect(await call('GET ' + path)).toEqual({ id: null, status: 'untested' })
    } finally {
      await close()
    }
  },
)

test.skipIf(!local).each([
  [{ error: 'failed', reason: 'network' }, 'network'],
  [{ error: 'timeout' }, 'timeout'],
  [{ text: 'unexpected synthetic output' }, 'response'],
] as const)('AC-RUN-08 live test reports only a classified failure for %j', async (result, reason) => {
  const { call, report, close } = await fixture()
  try {
    const path = '/bots/:botId/onboarding/:agentId/test'
    const { id } = await call<{ id: string }>('POST ' + path, { confirm: true })
    expect(await report()).toMatchObject({ id, test: true })
    await expect(report({ chatResult: { id, error: 'failed', reason: 'raw synthetic log' } })).rejects.toThrow()
    await report({ chatResult: { id, ...result } })
    expect(await call('GET ' + path)).toEqual({ id, status: 'failed', reason })
  } finally {
    await close()
  }
})

test.skipIf(!local)('a diagnostic uses the last available Bot slot and counts toward its daily budget', async () => {
  const { db, call, botId, send, read, report, close } = await fixture()
  try {
    await db.query(`insert into routing_budgets(bot_id,daily_runs,slots) values($1,1,1)`, [botId])
    const { id } = await call<{ id: string }>('POST /bots/:botId/onboarding/:agentId/test', { confirm: true })
    await send('also queued', true)
    expect(await report()).toMatchObject({ id, test: true })
    expect(await report()).toBeNull()
    expect(await report({ chatResult: { id, text: 'OK' } })).toBeNull()
    expect((await read()).items[0]).toMatchObject({ jobStatus: 'failed' })
    expect(await call('GET /bots/:botId/onboarding/:agentId/test')).toEqual({ id, status: 'passed' })
  } finally {
    await close()
  }
})

test.skipIf(!local)('expired work cannot be retried by polling or completed late', async () => {
  const { db, send, read, report, close } = await fixture()
  try {
    const { jobId: id } = await send('expires', true)
    expect(await report()).toMatchObject({ id })
    await db.query(`update chat_jobs set expires_at=now()-interval '1 second' where id=$1`, [id])
    expect(await report({ chatResult: { id, text: 'late' } })).toBeNull()
    expect((await read()).items.map((m) => m.jobStatus)).toEqual(['expired'])
    const retry = await send('retry', true)
    expect(await report()).toMatchObject({ id: retry.jobId, prompt: 'retry' })
  } finally {
    await close()
  }
})

test.skipIf(!local)(
  'one message selects an available Agent and model without changing the Bot or its default',
  async () => {
    const { c, agentId, botId, runnerId, profile, call, report, send, read, close } = await fixture()
    try {
      const profiles = [
        profile,
        { ...profile, key: 'other', fingerprint: 'other-account', name: 'Second', model: 'other-model' },
      ]
      await report({ profiles })
      const { agentId: second } = await call<{ agentId: string }>('POST /bots/:botId/onboarding', {
        runnerId,
        profile: 'other',
        fingerprint: 'other-account',
        consent: true,
        name: 'Second',
      })
      const grants = { profiles, approvedAgents: [agentId, second] }
      await report(grants)
      const list = () => call<{ items: ChatAgent[] }>('GET /conversations/:conversationId/agents')
      c.query = { botId: randomUUID() }
      await expect(list()).rejects.toMatchObject({ code: 'CHAT_RUN_DENIED' })
      c.query = { botId }
      const { items } = await list()
      expect(items.find((a) => a.agentId === second)).toEqual({
        agentId: second,
        name: 'Second',
        model: 'other-model',
        isDefault: false,
      })
      const pick = { text: 'one message', agentId: second, model: 'other-model' }
      const path = 'POST /conversations/:conversationId/messages'
      await expect(call(path, pick)).rejects.toMatchObject({ code: 'CHAT_SELECTION_REQUIRES_RUN' })
      expect(await report(grants)).toBeNull()
      const { jobId: id } = await call<{ jobId: string }>(path, { ...pick, run: true })
      expect(await report(grants)).toMatchObject({
        id,
        agentId: second,
        model: pick.model,
        botId,
        prompt: pick.text,
        test: false,
      })
      await report({ ...grants, chatResult: { id, text: 'reply' } })
      expect((await read()).items[1]).toMatchObject({ actorId: botId, text: 'reply' })
      expect((await list()).items.find((a) => a.isDefault)?.agentId).toBe(agentId)
      await send('back to auto', true)
      expect(await report(grants)).toMatchObject({ agentId, botId, prompt: 'back to auto' })
    } finally {
      await close()
    }
  },
)

test.skipIf(!local)(
  'an unavailable selection never falls back, and a project message cannot use a non-project grant',
  async () => {
    const { db, c, botId, agentId, call, report, send, close } = await fixture()
    try {
      for (const selection of [{ agentId: randomUUID() }, { agentId, model: 'unapproved' }]) {
        await expect(
          call('POST /conversations/:conversationId/messages', { ...selection, text: 'no fallback', run: true }),
        ).rejects.toMatchObject({ code: 'CHAT_AGENT_UNAVAILABLE' })
      }
      const projectId = randomUUID()
      await db.query(
        `insert into projects(id,key,name,statuses,transitions,workflows) values($1,'SYN','Synthetic','{}','{}','{}')`,
        [projectId],
      )
      c.params.conversationId = (
        await call<{ id: string }>('POST /conversations', { projectId, participantIds: [botId] })
      ).id
      await expect(send('project content', true)).rejects.toMatchObject({
        code: 'CHAT_RUN_REQUIRES_ONE_BOT_AND_NO_PROJECT',
      })
      expect(await report()).toBeNull()
    } finally {
      await close()
    }
  },
)

const onboardingPath = '/bots/:botId/onboarding'
const revokePath = 'PATCH /devices/:id/agents/:agentId/grants'
test.skipIf(!local)('AC-RUN-02/12 revoke one shared account authorization without affecting another Bot', async () => {
  const { db, c, call, botId, runnerId, agentId, profile, report, send, read, close } = await fixture()
  try {
    await db.query(`update routing_devices set purpose='shared' where id=$1`, [runnerId])
    const other = randomUUID()
    await db.query(`insert into members(actor_id,name,type,role) values($1,'Beta','bot','member')`, [other])
    await db.query(`insert into bots(actor_id,state) values($1,'active')`, [other])
    c.params.botId = other
    await call('POST /bots/:botId/runners', { runnerId })
    const selection = { runnerId, profile: profile.key, fingerprint: profile.fingerprint }
    expect(await call('POST ' + onboardingPath, selection)).toMatchObject({ pending: true })
    const { agentId: second } = await call<{ agentId: string }>('POST ' + onboardingPath, {
      ...selection,
      consent: true,
    })
    const both = { approvedAgents: [agentId, second] }
    await report(both)
    c.params.botId = botId
    const { jobId: id } = await send('in flight', true)
    expect(await report(both)).toMatchObject({ id, agentId })
    c.params.id = runnerId
    await call(revokePath, { revoke: 'account' })
    await report({ ...both, chatResult: { id, text: 'stale answer' } })
    expect((await read()).items.map((m) => m.jobStatus)).toEqual(['failed'])
    expect(await call('GET ' + onboardingPath)).toMatchObject({
      agents: [{ ready: false, reason: 'CONNECTION_UNAVAILABLE' }],
    })
    c.params.botId = other
    expect(await call('GET ' + onboardingPath)).toMatchObject({ agents: [{ agentId: second, ready: true }] })
  } finally {
    await close()
  }
})

test.skipIf(!local)(
  'AC-RUN-16 draining blocks intake, can be cancelled, and detaches after the last result',
  async () => {
    const { call, send, report, read, agentId, close } = await fixture()
    try {
      const change = (action: string) => call('PATCH ' + onboardingPath + '/:agentId', { action })
      const { jobId: id } = await send('complete before unlink', true)
      expect(await report()).toMatchObject({ id, agentId })
      await change('detach')
      expect(await call('GET ' + onboardingPath)).toMatchObject({ agents: [{ state: 'draining', ready: false }] })
      await change('cancel')
      expect(await call('GET ' + onboardingPath)).toMatchObject({ agents: [{ state: 'active' }] })
      await change('detach')
      await report({ chatResult: { id, text: 'last reply' } })
      expect((await read()).items.at(-1)?.text).toBe('last reply')
      expect(await call('GET ' + onboardingPath)).toMatchObject({ agents: [], links: [{ state: 'active' }] })
    } finally {
      await close()
    }
  },
)

test.skipIf(!local)(
  'AC-RUN-04/06/20 expired credentials, scans, drafts and pending requests cannot authorize work',
  async () => {
    const { db, c, runnerId, profile, call, report, close } = await fixture()
    try {
      const selection = { runnerId, profile: profile.key, fingerprint: profile.fingerprint }
      await call('PATCH ' + onboardingPath + '/:agentId', { action: 'stop' })
      await call('PUT ' + onboardingPath + '/draft', { ...selection, step: 3 })
      const { request } = await call<{ request: { id: string } }>('POST ' + onboardingPath, selection)
      await db.query(
        `update onboarding_drafts set expires_at=now()-interval '1 second';update onboarding_requests set expires_at=now()-interval '1 second'`,
      )
      c.params.id = runnerId
      c.params.requestId = request.id
      await expect(call('PATCH /devices/:id/requests/:requestId', { action: 'approve' })).rejects.toMatchObject({
        code: 'REQUEST_NOT_FOUND',
      })
      expect(await call('GET ' + onboardingPath)).toMatchObject({ draft: null, requests: [] })
      await report({ scannedAt: new Date(Date.now() - 8 * 86400000).toISOString() })
      await expect(call('POST ' + onboardingPath, { ...selection, consent: true })).rejects.toMatchObject({
        code: 'PROFILE_CHANGED',
      })
      await db.query(`update routing_devices set valid_until=now()-interval '1 second' where id=$1`, [runnerId])
      await expect(report()).rejects.toMatchObject({ code: 'DEVICE_DENIED' })
    } finally {
      await close()
    }
  },
)

test.skipIf(!local)(
  'AC-RUN-09 twentieth unattended Run exhausts the account cap but direct chat is still allowed',
  async () => {
    const { db, c, botId, runnerId, agentId, report, call, send, close } = await fixture()
    try {
      const projectId = randomUUID(),
        issueId = randomUUID()
      await db.query(
        `insert into projects(id,key,name,statuses,transitions,workflows) values($1,'SYN','Synthetic','{}','{}','{}')`,
        [projectId],
      )
      await db.query(
        `insert into issues(id,project_id,key,title,type,status,priority,rank,assignment,assignee_id) values($1,$2,'SYN-1','Sample','Task','Todo','Normal',1,'accepted',$3)`,
        [issueId, projectId, botId],
      )
      await db.query('update agent_placements set background=true,daily_runs=20 where agent_id=$1', [agentId])
      await call('PATCH ' + onboardingPath + '/:agentId', { action: 'map', projectId, mode: 'scratch' })
      const bindingId = (await db.query('select id from routing_bindings where agent_id=$1', [agentId])).rows[0].id
      await report({ approved: [bindingId], backgroundAgents: [agentId] })
      const add = (count: number, background: boolean) =>
        db.query(
          `insert into runs(issue_id,actor_id,status,lease_until,revision,data) select $1,$2,'succeeded',now(),1,$3 from generate_series(1,$4::int)`,
          [issueId, botId, { agentId, runnerId, background }, count],
        )
      await add(5, false)
      await add(19, true)
      const status = async () =>
        (await call<{ agents: { capabilities: { autonomous: boolean } }[] }>('GET ' + onboardingPath)).agents[0]!
          .capabilities
      expect(await status()).toMatchObject({ work: true, chat: true, autonomous: true })
      await report({ approved: [bindingId], backgroundAgents: [] })
      expect(await status()).toMatchObject({ work: true, chat: true, autonomous: false })
      await report({ approved: [bindingId], backgroundAgents: [agentId] })
      await add(1, true)
      expect(await status()).toMatchObject({ work: true, chat: true, autonomous: false })
      await db.query(`select set_config('app.actor_id',$1,true)`, [botId])
      const self = context(db, { ...c.actor, type: 'bot', id: botId, role: 'member' }, c.workspace)
      self.params.ref = issueId
      self.body = { version: 1, bindingId }
      await expect(handlers.get('POST /issues/:ref/dispatch')!(self)).rejects.toMatchObject({
        code: 'BUDGET_EXHAUSTED',
      })
      const { jobId: id } = await send('direct message', true)
      expect(await report()).toMatchObject({ id, agentId })
    } finally {
      await close()
    }
  },
)

test.skipIf(!local)(
  'rich edits preserve history until withdrawal, including across plain-text replacements',
  async () => {
    const { c, call, read, close } = await fixture()
    try {
      const path = '/conversations/:conversationId/messages'
      const content = {
        blocks: [
          { type: 'text', text: '@bots is quoted, not a summon' },
          { type: 'visual', summary: 'Three', source: 'root = Metric("Count", 3)' },
        ],
      }
      c.params.messageId = (await call<{ id: string }>('POST ' + path, { content })).id
      expect((await read()).items[0]).toMatchObject({ content, text: '@bots is quoted, not a summon\n\nThree' })
      const change = 'PATCH ' + path + '/:messageId'
      await call(change, { action: 'edit', version: 1, content: { blocks: [{ type: 'text', text: 'corrected' }] } })
      await expect(call(change, { action: 'edit', version: 1, content })).rejects.toThrow('CHAT_STALE')
      await call(change, { action: 'edit', version: 2, text: 'plain' })
      expect((await read()).items[0]?.content).toBeUndefined()
      c.query = { revision: '1' }
      const detail = 'GET ' + path + '/:messageId/content'
      expect(await call(detail)).toMatchObject(content)
      await call(change, { action: 'withdraw', version: 3 })
      await expect(call(detail)).rejects.toThrow('CONTENT_NOT_FOUND')
    } finally {
      await close()
    }
  },
)

test.skipIf(!local)(
  'one authorized Bot report persists a mixed reply and degrades only the invalid visual',
  async () => {
    const { send, report, read, close } = await fixture()
    try {
      const { jobId: id } = await send('show count', true)
      expect(await report()).toMatchObject({ id, visual: true })
      const metric = { type: 'visual', summary: 'Three', source: 'root = Metric("Count", 3)' }
      const tail = { type: 'text', text: 'End' }
      const chatResult = {
        id,
        text: 'ignored',
        content: { blocks: [metric, { type: 'visual', summary: 'Fallback', source: 'root = Unknown()' }, tail] },
      }
      await report({ chatResult })
      await report({ chatResult })
      const { items } = await read()
      expect(items).toHaveLength(2)
      expect(items[1]).toMatchObject({
        text: 'Three\n\nFallback\n\nEnd',
        content: { blocks: [metric, { type: 'text', text: 'Fallback' }, tail] },
      })
    } finally {
      await close()
    }
  },
)

test.skipIf(!local)('invalid Bot documents fail once and text-only requests never publish a chart', async () => {
  const { send, report, read, close } = await fixture()
  try {
    const bad = await send('show count', true)
    await report()
    const block = { type: 'visual', summary: 'bad', source: 'root = Invalid()' }
    const chatResult = { id: bad.jobId, text: 'bad', content: { blocks: [block, block, block] } }
    await report({ chatResult })
    await report({ chatResult })
    expect((await read()).items).toMatchObject([{ jobStatus: 'failed' }])
    const { jobId: id } = await send('plain text please', true)
    expect(await report()).toMatchObject({ id, visual: false })
    await report({
      chatResult: { id, text: 'Three', content: { blocks: [{ ...block, source: 'root = Metric("Count", 3)' }] } },
    })
    const reply = (await read()).items[2]
    expect(reply?.text).toBe('Three')
    expect(reply?.content).toBeUndefined()
  } finally {
    await close()
  }
})

test.skipIf(!local)(
  'complete visual blocks survive reconnect, reject rewrites and finalize into a linked version',
  async () => {
    const { c, call, read, close } = await fixture()
    try {
      const path = '/conversations/:conversationId/messages'
      const change = 'PATCH ' + path + '/:messageId'
      const visual = { type: 'visual', summary: 'Three', source: 'root = Metric("Count", 3)' }
      const content = { blocks: [visual] }
      const first = await call<{ id: string }>('POST ' + path, { stream: true, content })
      c.params.messageId = first.id
      expect((await read()).items[0]).toMatchObject({
        state: 'streaming',
        content: { interactive: false, blocks: [visual] },
      })
      await expect(
        call(change, { action: 'append', version: 1, content: { blocks: [{ ...visual, summary: 'changed' }] } }),
      ).rejects.toThrow('CHAT_PREVIEW_CHANGED')
      await call(change, { action: 'append', version: 1, text: 'done' })
      await expect(call(change, { action: 'finish', version: 1 })).rejects.toThrow('CHAT_STALE')
      await call(change, { action: 'finish', version: 2 })
      expect((await read()).items[0]).toMatchObject({
        state: 'complete',
        text: 'Three\n\ndone',
        content: { blocks: [visual, { type: 'text', text: 'done' }] },
      })
      await call('POST ' + path, { previousReportId: first.id, content })
      expect((await read()).items[1]).toMatchObject({ previousReportId: first.id })
      await expect(call('POST ' + path, { previousReportId: randomUUID(), content })).rejects.toThrow(
        'CHAT_REPORT_UNAVAILABLE',
      )
    } finally {
      await close()
    }
  },
)
