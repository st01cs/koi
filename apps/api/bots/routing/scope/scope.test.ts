import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { afterAll, expect, test } from 'vitest'
import type { GrantRequest, Onboarding, Runner } from '../../../../../packages/sdk/onboarding.ts'
import { context, type Context, type Json } from '../../../core.ts'
import { register, device } from '../index.ts'
import { assignments } from '../inventory.ts'

const database = process.env.DATABASE_URL
const local = database && ['localhost', '127.0.0.1'].includes(new URL(database).hostname)
const pool = new Pool({ connectionString: database })
afterAll(() => pool.end())
const handlers = new Map<string, (c: Context) => Promise<unknown>>()
register((method, path, fn) => handlers.set(`${method} ${path}`, fn))
const root = '/bots/:botId/onboarding'

async function fixture(personal = false) {
  const db = await pool.connect()
  const close = async () => {
    await db.query('rollback')
    db.release()
  }
  try {
    const space = randomUUID(),
      admin = randomUUID(),
      member = randomUUID(),
      botId = randomUUID()
    await db.query('begin')
    await db.query(`select set_config('app.workspace_id',$1,true),set_config('app.actor_id',$2,true)`, [space, admin])
    await db.query(`insert into spaces(id,name,bot_model) values(tenant(),'Synthetic scope',true)`)
    await db.query(
      `insert into members(actor_id,name,type,role) values(principal(),'Owner','human','admin'),($1,'Bot','bot','member'),($2,'Maintainer','human','member')`,
      [botId, member],
    )
    await db.query(`insert into bots(actor_id,state,maintainer_ids) values($1,'active',array[$2::uuid])`, [
      botId,
      member,
    ])
    async function project(key: string): Promise<string> {
      return (
        await db.query(`insert into projects(key,name,statuses,transitions) values($1,$1,'{}','{}') returning id`, [
          key,
        ])
      ).rows[0].id
    }
    const hide = (actor: string, id: string) =>
      db.query(`insert into project_roles(actor_id,project_id,role) values($1,$2,'none')`, [actor, id])
    async function call<T = unknown>(
      route: string,
      body: Json = {},
      params: Record<string, string> = {},
      actor: string = admin,
    ) {
      const role = actor === admin ? 'admin' : 'member'
      const c = context(
        db,
        { id: actor, type: 'human', status: 'active', role, name: role, capabilities: [] },
        { id: space, name: 'Synthetic scope', role, botModel: true },
      )
      await db.query(`select set_config('app.actor_id',$1,true)`, [actor])
      c.params = { botId, ...params }
      c.body = body
      return (await handlers.get(route)!(c)) as T
    }
    const { id: runnerId, pairCode } = await call<{ id: string; pairCode: string }>('POST /devices', {
      name: 'Synthetic',
      purpose: personal ? 'personal' : 'shared',
      trust: 1,
    })
    const pair = await device(db, space, runnerId, 'pair', { pairCode })
    if (!('credential' in pair)) throw Error('Expected device proof')
    const input = { runnerId, profile: 'local', fingerprint: 'synthetic', consent: true }
    const report = async (extra: Json = {}): Promise<Awaited<ReturnType<typeof assignments>>['assignments']> => {
      const value = await device(db, space, runnerId, 'report', {
        credential: pair.credential,
        accepting: true,
        isolated: true,
        engines: ['codex'],
        profiles: [
          {
            key: input.profile,
            name: 'Synthetic',
            engine: 'codex',
            fingerprint: input.fingerprint,
            auth: 'local',
            status: 'ready',
          },
        ],
        approved: [],
        modes: ['scratch', 'worktree', 'checkout'],
        repositories: ['repo'],
        slots: 1,
        tools: [],
        os: 'test',
        arch: 'test',
        ...extra,
      })
      if (!('assignments' in value)) throw Error('Expected assignments')
      expect(value.supportsBackgroundBlocks).toBe(true)
      if (!personal) expect(value.personalAgents).toEqual({})
      return value.assignments
    }
    await report()
    await call('POST /bots/:botId/runners', { runnerId })
    const attach = (body: Json) => call<{ agentId: string; created: boolean }>(`POST ${root}`, { ...input, ...body })
    const map = (agentId: string, body: Json) => call(`PATCH ${root}/:agentId`, { action: 'map', ...body }, { agentId })
    const revoke = (agentId: string, revoke: string) =>
      call('PATCH /devices/:id/agents/:agentId/grants', { revoke }, { id: runnerId, agentId })
    const read = (actor?: string) => call<Onboarding>(`GET ${root}`, {}, {}, actor)
    const workspace = { type: 'workspace', workspaceId: space }
    return {
      runnerId,
      close,
      db,
      admin,
      member,
      botId,
      project,
      hide,
      call,
      report,
      attach,
      map,
      revoke,
      read,
      workspace,
      input,
    }
  } catch (e) {
    await close()
    throw e
  }
}

const scenario = test.skipIf(!local)
scenario(
  'AC-RUN-10 one assignment with ordered, separately approved projects and independent background permission',
  async () => {
    const { close, project, attach, report, read, map, revoke } = await fixture()
    try {
      const a = await project('AAA'),
        b = await project('BBB')
      const args = { projectScope: { type: 'selected', projectIds: [a, b] }, projectId: b, background: true }
      const { agentId } = await attach(args)
      const first = await report()
      expect(first).toHaveLength(1)
      const assignment = first[0]!
      expect(assignment).toMatchObject({
        agentId,
        botName: 'Bot',
        projectId: b,
        background: true,
        dailyRuns: 20,
        scopeId: expect.any(String),
        bindings: [
          { projectId: b, projectKey: 'BBB' },
          { projectId: a, projectKey: 'AAA' },
        ],
      })
      expect(assignment.bindingId).toBe(assignment.bindings[0]!.bindingId)
      expect(await attach(args)).toEqual({ agentId, created: false })
      const approval = { approved: [assignment.bindings[1]!.bindingId], approvedAgents: [agentId] }
      expect(await report(approval)).toEqual(first)
      expect((await read()).agents[0]).toMatchObject({
        projectId: b,
        bindings: [{ approved: false }, { approved: true }],
        capabilities: { work: true, autonomous: false },
      })
      await report({ ...approval, backgroundBlocks: [{ agentId, reason: 'BACKGROUND_QUOTA_ZERO' }] })
      expect((await read()).devices[0]?.report).not.toHaveProperty('backgroundBlocks')
      await report({ ...approval, backgroundAgents: [agentId] })
      const snapshot = await read()
      expect(snapshot.agents[0]?.capabilities.autonomous).toBe(true)
      expect(snapshot.devices[0]?.report).not.toHaveProperty('backgroundAgents')
      await revoke(agentId, 'background')
      expect((await read()).agents[0]?.capabilities.autonomous).toBe(false)
      await map(agentId, { projectScope: args.projectScope, projectId: b })
      const changed = (await report(approval))[0]!
      expect(changed.scopeId).not.toBe(assignment.scopeId)
      expect(changed.background).toBe(false)
      expect((await read()).agents[0]?.capabilities.work).toBe(false)
      await map(agentId, { projectScope: { type: 'none' } })
      expect((await report())[0]).toMatchObject({ bindings: [], projectScope: { type: 'none' }, bindingId: null })
    } finally {
      await close()
    }
  },
)

scenario(
  'AC-RUN-02 workspace grants include future projects but never recreate revoked, paused or expired bindings',
  async () => {
    const { close, db, project, workspace, attach, report, map, revoke, call, hide, botId, admin } = await fixture()
    try {
      const { agentId } = await attach({ projectScope: workspace })
      const first = (await report())[0]!
      expect(first).toMatchObject({ bindings: [], projectScope: workspace })
      const grants = async () => (await call<{ items: Runner[] }>('GET /devices')).items[0]?.grants
      expect(await grants()).toMatchObject([{ agentId, project: true }])
      const a = await project('AAA'),
        b = await project('BBB'),
        c = await project('CCC')
      await hide(botId, await project('BOT'))
      await hide(admin, await project('OWNER'))
      const pending = (await report())[0]!
      expect((await db.query('select principal() as actor')).rows[0].actor).toBeNull()
      expect(pending.scopeId).toBe(first.scopeId)
      expect(pending.bindings.map((x) => x.projectId).sort()).toEqual([a, b, c].sort())
      for (const [id, state] of [
        [a, 'revoked'],
        [b, 'paused'],
      ] as const)
        await call(
          'PATCH /bots/:botId/bindings/:id',
          { state },
          { id: pending.bindings.find((x) => x.projectId === id)!.bindingId },
        )
      await db.query(`update routing_bindings set valid_until=now() where project_id=$1`, [c])
      const future = await project('NEW')
      const again = await report()
      expect(again[0]?.bindings).toEqual([{ projectId: future, projectKey: 'NEW', bindingId: expect.any(String) }])
      expect(await report()).toEqual(again)
      await revoke(agentId, 'project')
      await project('MORE')
      const withdrawn = (await report())[0]!
      expect(withdrawn).toMatchObject({ projectScope: { type: 'none' }, bindings: [] })
      expect(withdrawn.scopeId).not.toBe(first.scopeId)
      expect(await grants()).toMatchObject([{ agentId, project: false }])
      await map(agentId, { projectScope: workspace })
      expect((await report())[0]?.bindings).toHaveLength(5)
      await db.query('update agent_placements set workspace_scope_until=now() where agent_id=$1', [agentId])
      await project('LATE')
      expect((await report())[0]).toMatchObject({ projectScope: { type: 'none' }, bindings: [] })
    } finally {
      await close()
    }
  },
)

scenario('AC-RUN-02 a suspended owner or demoted approver cannot extend a workspace grant', async () => {
  const { close, db, admin, project, workspace, attach, report } = await fixture()
  try {
    await project('FIRST')
    await attach({ projectScope: workspace })
    expect((await report())[0]?.bindings).toHaveLength(1)
    await db.query(`update members set status='suspended' where actor_id=$1`, [admin])
    await project('NEXT')
    expect((await report())[0]?.bindings).toEqual([])
    await db.query(`update members set status='active',role='member' where actor_id=$1`, [admin])
    expect((await report())[0]?.bindings).toEqual([])
    expect((await db.query('select from routing_bindings')).rowCount).toBe(1)
  } finally {
    await close()
  }
})

scenario(
  'AC-RUN-02 only an admin can approve the exact requested projects, and hidden scopes stay private',
  async () => {
    const { close, project, call, input, member, read, report, hide, workspace } = await fixture()
    try {
      const a = await project('AAA'),
        b = await project('BBB')
      const request = async (projectScope: Json) =>
        (await call<{ request: GrantRequest }>(`POST ${root}`, { ...input, projectScope }, {}, member)).request
      const scope = { type: 'selected', projectIds: [a, b] }
      const pending = await request(scope)
      expect(pending.scope.projectScope).toEqual(scope)
      expect(pending.grants).toEqual([])
      const path = 'PATCH /devices/:id/requests/:requestId',
        params = { id: input.runnerId, requestId: pending.id }
      await expect(call(path, { action: 'approve', grants: ['project'] }, params, member)).rejects.toMatchObject({
        code: 'GRANT_DENIED',
      })
      await call(path, { action: 'approve' }, params)
      const broader = await request(workspace)
      expect(broader.grants).toEqual([])
      expect(broader.required).toContain('project')
      await call(path, { action: 'deny' }, { ...params, requestId: broader.id })
      expect((await request(workspace)).id).not.toBe(broader.id)
      const { agentId } = await call<{ agentId: string }>(`POST ${root}`, { ...input, projectScope: scope }, {}, member)
      await expect(
        call(`PATCH ${root}/:agentId`, { action: 'map', projectScope: workspace }, { agentId }, member),
      ).rejects.toMatchObject({ code: 'GRANT_DENIED' })
      expect((await report())[0]?.bindings).toHaveLength(2)
      await hide(member, b)
      expect(JSON.stringify(await read(member))).not.toContain(b)
      expect((await report())[0]?.bindings.map((x) => x.projectId)).toEqual([a])
    } finally {
      await close()
    }
  },
)

scenario('AC-RUN-15 repository mappings require one visible project and a matching primary', async () => {
  const { close, project, workspace, attach, map, read, report, hide, admin } = await fixture()
  try {
    const a = await project('AAA'),
      b = await project('BBB')
    await expect(attach({ background: true })).rejects.toMatchObject({ status: 422 })
    const { agentId } = await attach({})
    await expect(map(agentId, { projectScope: workspace, directWrite: true })).rejects.toMatchObject({ status: 422 })
    expect((await report())[0]?.projectScope).toEqual({ type: 'none' })
    for (const projectScope of [workspace, { type: 'none' }, { type: 'selected', projectIds: [a, b] }])
      await expect(map(agentId, { projectScope, repository: 'repo' })).rejects.toMatchObject({ status: 422 })
    await expect(
      map(agentId, { projectScope: { type: 'selected', projectIds: [a] }, projectId: b }),
    ).rejects.toMatchObject({ status: 422 })
    await expect(
      map(agentId, { projectScope: { type: 'workspace', workspaceId: randomUUID() } }),
    ).rejects.toMatchObject({ status: 404 })
    await hide(admin, b)
    await expect(map(agentId, { projectScope: { type: 'selected', projectIds: [a, b] } })).rejects.toMatchObject({
      status: 404,
    })
    expect((await read()).agents[0]?.bindings).toEqual([])
    await expect(map(agentId, { projectId: a, repository: 'repo', mode: 'checkout' })).rejects.toMatchObject({
      code: 'DIRECT_WRITE_REQUIRED',
    })
    await map(agentId, { projectScope: { type: 'selected', projectIds: [a] }, repository: 'repo' })
    expect((await report())[0]).toMatchObject({ projectId: a, repository: 'repo', mode: 'worktree' })
    await map(agentId, { projectId: a })
    expect((await report())[0]).toMatchObject({ projectScope: { type: 'selected', projectIds: [a] }, mode: 'scratch' })
  } finally {
    await close()
  }
})

scenario('AC-RUN-21 a project exclusion hides an entire pending request and blocks blind approval', async () => {
  const { close, project, call, input, member, admin, read, hide } = await fixture()
  try {
    const a = await project('AAA'),
      b = await project('BBB')
    const projectScope = { type: 'selected', projectIds: [a, b] }
    const { request } = await call<{ request: GrantRequest }>(`POST ${root}`, { ...input, projectScope }, {}, member)
    expect((await read()).devices[0]?.requests[0]?.id).toBe(request.id)
    await hide(admin, b)
    expect((await read()).devices[0]?.requests).toEqual([])
    await expect(
      call(
        'PATCH /devices/:id/requests/:requestId',
        { action: 'approve' },
        { id: input.runnerId, requestId: request.id },
      ),
    ).rejects.toMatchObject({ code: 'REQUEST_NOT_FOUND' })
    await hide(member, b)
    expect((await read(member)).requests).toEqual([])
  } finally {
    await close()
  }
})

scenario('AC-RUN-10 legacy bindings keep their exact ID and never gain a workspace epoch', async () => {
  const { close, project, attach, db, report } = await fixture()
  try {
    const projectId = await project('OLD')
    const { agentId } = await attach({ projectId })
    const { id: bindingId } = (
      await db.query(`update routing_bindings set scope_id=null,scope_position=null where agent_id=$1 returning id`, [
        agentId,
      ])
    ).rows[0]
    await db.query(
      'update agent_placements set scope_id=null,scope_requested_by=null,scope_approved_by=null where agent_id=$1',
      [agentId],
    )
    await project('NEW')
    expect(await report()).toMatchObject([
      {
        scopeId: null,
        projectId,
        bindingId,
        projectScope: { type: 'selected', projectIds: [projectId] },
        bindings: [{ projectId, bindingId }],
      },
    ])
  } finally {
    await close()
  }
})

scenario(
  'automatic setup requires a human admin and matching consent; only changes the selected project on creation',
  async () => {
    const { close, db, botId, member, project, input, attach, call, read } = await fixture()
    try {
      const projectId = await project('AUTO')
      const other = await project('OTHER')
      const autoExecute = { projectId, includePending: false }
      const args = { ...input, projectId, background: true, autoExecute }
      await expect(call(`POST ${root}`, args, {}, member)).rejects.toMatchObject({ code: 'HUMAN_ADMIN_REQUIRED' })
      for (const patch of [{ consent: false }, { background: false }, { projectId: other }])
        await expect(attach({ ...args, ...patch })).rejects.toMatchObject({ code: 'PROJECT_MISMATCH' })
      expect((await read()).agents).toHaveLength(0)
      const policies = async () =>
        (
          await db.query(
            `select project_id, assignment_mode,level,daily_creates,assignment_since='-infinity' as pending from activity_policies where bot_id=$1`,
            [botId],
          )
        ).rows
      expect(await policies()).toEqual([])
      expect((await attach(args)).created).toBe(true)
      const expected = [
        { project_id: projectId, assignment_mode: 'execute', level: 2, daily_creates: 0, pending: false },
      ]
      expect(await policies()).toEqual(expected)
      expect((await attach({ ...args, autoExecute: { projectId, includePending: true } })).created).toBe(false)
      expect(await policies()).toEqual(expected)
    } finally {
      await close()
    }
  },
)

scenario('AC-RUN-20 explicit pending opt-in preserves higher autonomy and creation limits', async () => {
  const { close, db, botId, project, attach } = await fixture()
  try {
    const projectId = await project('AUTO')
    const other = await project('OTHER')
    const autoExecute = { projectId, includePending: true }
    await expect(
      attach({ background: true, projectScope: { type: 'selected', projectIds: [projectId, other] }, autoExecute }),
    ).rejects.toMatchObject({ code: 'PROJECT_MISMATCH' })
    await db.query(
      `insert into activity_policies(bot_id,project_id,level,daily_creates,assignment_mode,authorized_by) values($1,$2,4,7,'notify',principal())`,
      [botId, projectId],
    )
    await attach({ projectId, background: true, autoExecute })
    const { rows } = await db.query(
      `select assignment_mode,level,daily_creates,assignment_since='-infinity' as pending from activity_policies where bot_id=$1`,
      [botId],
    )
    expect(rows).toEqual([{ assignment_mode: 'execute', level: 4, daily_creates: 7, pending: true }])
  } finally {
    await close()
  }
})

scenario(
  'existing Agent needs explicit owner-admin consent and fresh local approval to enable background',
  async () => {
    const { close, project, attach, read, call, member, report, revoke, workspace } = await fixture()
    try {
      await project('KOI')
      const { agentId } = await attach({ projectScope: workspace, background: false })
      const original = (await read()).agents[0]!
      const enable = { action: 'enableBackground', version: original.version, dailyRuns: 20, consent: true }
      const patch = (body: Json, actor?: string) => call(`PATCH ${root}/:agentId`, body, { agentId }, actor)
      await expect(patch(enable, member)).rejects.toMatchObject({ code: 'GRANT_DENIED' })
      await expect(patch({ ...enable, consent: false })).rejects.toThrow()
      await expect(patch({ ...enable, dailyRuns: 0 })).rejects.toThrow()
      await expect(patch({ ...enable, version: original.version + 1 })).rejects.toThrow()
      expect((await read()).agents[0]?.background).toBe(false)
      const approved = original.bindings!.map((b) => b.bindingId)
      expect(approved).toHaveLength(1)
      const grants = { approved, approvedAgents: [agentId], backgroundAgents: [agentId] }
      await report(grants)
      await patch(enable)
      const updated = (await read()).agents[0]!
      expect(updated).toMatchObject({
        agentId,
        background: true,
        dailyRuns: 20,
        projectScope: original.projectScope,
        capabilities: { autonomous: false },
      })
      expect(updated.bindings!.map((b) => b.bindingId)).toEqual(approved)
      expect(await report({ ...grants, backgroundAgents: [] })).toMatchObject([
        { agentId, background: true, dailyRuns: 20 },
      ])
      await report(grants)
      expect((await read()).agents[0]?.capabilities.autonomous).toBe(true)
      await revoke(agentId, 'background')
      await expect(patch(enable)).rejects.toThrow()
      expect((await read()).agents[0]?.background).toBe(false)
    } finally {
      await close()
    }
  },
)

scenario('AC-RUN-02 only original owner-created personal assignments carry creation proof', async () => {
  const { db, close, attach, runnerId, member, admin } = await fixture(true)
  try {
    const { agentId } = await attach({})
    const proof = async () => (await assignments(db, runnerId)).personalAgents[agentId]
    expect(await proof()).toEqual(expect.any(String))
    await db.query('update routing_devices set owner_id=$1 where id=$2', [member, runnerId])
    expect(await proof()).toBeUndefined()
    await db.query('update routing_devices set owner_id=$1 where id=$2', [admin, runnerId])
    await db.query(
      `insert into agent_config_revisions(bot_id,agent_id,version,connection_id,config)
      select bot_id,agent_id,2,connection_id,config from agent_config_revisions where agent_id=$1`,
      [agentId],
    )
    expect(await proof()).toBeUndefined()
  } finally {
    await close()
  }
})
