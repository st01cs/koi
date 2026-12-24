import assert from 'node:assert/strict'
import { realpathSync, statfsSync } from 'node:fs'
import os from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { Client as Pg } from 'pg'
import { Client, ClientError, type Bot, type Issue, type Page, type Run } from '../packages/sdk/index.ts'
import { setup, delegate } from './bot-flow.ts'
import { baseUrl } from './fixture.ts'

// Standalone synthetic preflight. Only verify-koi's disposable cluster and runtime role.
const url = new URL(process.env.DATABASE_URL!)
assert(
  process.env.KOI_LOAD === 'synthetic' &&
    realpathSync(os.homedir()) === process.cwd() &&
    process.cwd().includes('/koi-verify-'),
)
assert(
  url.hostname === '127.0.0.1' &&
    url.username === 'app' &&
    url.pathname === '/postgres' &&
    url.port &&
    url.port !== '5432' &&
    url.port === process.env.PGPORT &&
    !url.search,
)
assert(new URL(baseUrl).hostname === url.hostname)
const disk = statfsSync('.')
assert(disk.bavail * disk.bsize > 8 * 1024 ** 3, 'Need 8 GiB of free temporary storage')
const out = (value: object) => console.log(JSON.stringify(value))
async function parallel<T>(n: number, concurrency: number, op: (i: number) => Promise<T>) {
  let cursor = 0
  const results: T[] = []
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (cursor < n) {
        const i = cursor++
        results[i] = await op(i)
      }
    }),
  )
  return results
}
type Id = { id: string }
const db = new Pg({ connectionString: url.href })
const queries = ['客户端', '同步 API', 'Search 99', '定义', 'component']
const mix = ['read', 'read', 'read', 'read', 'update', 'search', 'bot', 'bot', 'activity', 'activity'] as const
const workload = {
  people: 100,
  authenticatedHumans: 1,
  ordinaryBots: 100,
  agents: 300,
  homeFiles: 10000,
  issues: 100000,
  history: 1000000,
  devices: 100,
  runs: 50,
  streams: 50,
  concurrency: 8,
  warmup: 40,
  samples: 400,
  mix,
  queries,
  network: 'loopback',
  storage: 'temporary local PGDATA',
  model: 'synthetic',
}
async function run() {
  await db.connect()
  out({
    workload,
    cpu: os.cpus()[0]?.model,
    ram: os.totalmem(),
    os: os.platform(),
    arch: os.arch(),
    node: process.version,
    postgres: (await db.query('show server_version')).rows[0].server_version,
  })
  const { admin, owner, workspace, project } = await setup()
  const projectId = project.id
  const device = new Client({ version: 'v2', baseUrl, workspace: workspace.id })
  const bots = await parallel(100, 6, async (i) => {
    const name = `atlas-${i}`
    const b = await admin.post<Bot>('/bots', { name, username: name, state: 'active' })
    const root = '/bots/' + b.id
    const self = await delegate(admin, b)
    const connection = await admin.post<Id>(root + '/connections', {
      engine: 'codex',
      provider: 'synthetic',
      auth: 'local',
      models: ['sample'],
    })
    const d = await admin.post<Id & { pairCode: string }>('/devices', {
      name: `station-${i}`,
      purpose: 'dedicated',
      trust: 1,
    })
    await admin.post(root + '/runners', { runnerId: d.id })
    const configure = (name: string) =>
      admin.post<{ agentId: string }>(root + '/agents', {
        runnerId: d.id,
        manualProfile: name,
        connectionId: connection.id,
        name,
        model: 'sample',
      })
    const { agentId } = await configure('Builder')
    await configure('Reviewer')
    await configure('Tester')
    const room = await admin.post<Id>('/conversations', { participantIds: [b.id], projectId })
    return { self, root, device: d, agentId, id: b.id, messages: `/conversations/${room.id}/messages` }
  })
  // Only historical ballast is seeded in SQL. All sampled operations go through the running HTTP server.
  await db.query(`select set_config('app.workspace_id',$1,false),set_config('app.actor_id',$2,false)`, [
    workspace.id,
    owner.actor.id,
  ])
  await db.query(`insert into members(type,name,role) select 'human','QA-'||n,'member' from generate_series(1,99)n`)
  await db.query(
    `insert into issues(key,title,description,project_id,type,status,priority,rank,fields)
 select 'WEB-'||n,case when n%50=0 then '客户端同步 API ' when n%13=0 then '自定义组件 ' else '工程任务 Search ' end||n,'验证用例',$1,'Task','To Do','Medium',n,jsonb_build_object('component',case when n%5=0 then 'sdk' else 'ui' end) from generate_series(1,99950)n`,
    [projectId],
  )
  await db.query('update projects set counter=99950 where id=$1', [projectId])
  assert.equal(
    (
      await db.query(
        `insert into bot_home_versions(bot_id,path,version,content,source,reason) select actor_id,'knowledge/shared/note-'||n||'.md',1,'reference','initial','fixture' from bots cross join generate_series(1,97)n where kind='ordinary'`,
      )
    ).rowCount,
    9700,
  )
  for (let batch = 0; batch < 100; batch++) {
    const r = await db.query(
      `insert into chat_messages(room_id,body,state,position,changed) select id,'history '||n,'complete',n,n from chat_rooms cross join generate_series($1::int,$2::int)n`,
      [batch * 100 + 1, batch * 100 + 100],
    )
    assert.equal(r.rowCount, 10000)
  }
  await db.query('update chat_rooms set cursor=10000')
  out({ stage: 'seeded', history: 1000000 })
  const stations = await parallel(100, 6, async (i) => {
    const b = bots[i]!
    const d = b.device
    const path = '/devices/' + d.id
    const { credential } = await device.post<{ credential: string }>(path + '/pair', { pairCode: d.pairCode })
    const binding = await admin.post<Id>(b.root + '/bindings', { agentId: b.agentId, projectId, runnerId: d.id })
    const report = () =>
      device.post(path + '/report', {
        credential,
        engines: ['codex'],
        modes: ['scratch'],
        isolated: true,
        accepting: true,
        tools: [],
        slots: 1,
        os: 'synthetic',
        arch: 'synthetic',
        approved: [binding.id],
      })
    await report()
    return { credential, report, agentId: b.agentId, bindingId: binding.id }
  })
  const live = await parallel(50, 5, async (i) => {
    const b = bots[i]!,
      { credential, agentId, bindingId } = stations[i]!
    const item = await admin.post<Issue>('/issues', { projectId, title: `Concurrent ${i}`, assigneeId: b.id })
    await b.self.post(`/issues/${item.id}/accept`, {})
    const run = await b.self.post<Run>(`/issues/${item.id}/start`, { credential, agentId, bindingId })
    const message = await b.self.post<Id & { version: number }>(b.messages, { stream: true })
    return { run, message, b, credential }
  })
  const check = async () => {
    const counts = (
      await db.query(
        `select (select count(*)::int from members where type='human') people,(select count(*)::int from bots where kind='ordinary') bots,(select count(*)::int from agent_configs) agents,(select count(*)::int from bot_home_versions h join bots b on h.bot_id=b.actor_id where kind='ordinary') files,(select count(*)::int from issues) issues,(select count(*)::int from routing_devices where last_seen>now()-interval '2 minutes') devices,(select count(*)::int from runs where status='running' and lease_until>now()) runs,(select count(*)::int from chat_messages where state='streaming') streams`,
      )
    ).rows[0]
    out({ counts })
    assert.deepEqual(counts, {
      people: 100,
      bots: 100,
      agents: 300,
      files: 10000,
      issues: 100000,
      devices: 100,
      runs: 50,
      streams: 50,
    })
  }
  await check()
  async function sample(i: number) {
    const kind = mix[i % 10]!,
      path = '/issues/WEB-' + (100 + ((i * 179) % 99000)),
      b = bots[i % 100]!
    const query = queries[Math.floor(i / 10) % 5]!
    const begin = performance.now()
    let error: string | undefined
    try {
      if (kind === 'read') await admin.get(path)
      if (kind === 'update') await admin.patch(path, { priority: 'High' })
      if (kind === 'bot') await admin.get(b.root)
      if (kind === 'activity') await admin.get(b.root + '/activity?projectId=' + projectId)
      if (kind === 'search') {
        const filter = query === 'component' ? 'field=component&value=sdk' : 'q=' + encodeURIComponent(query)
        const page = await admin.get<Page<Issue>>(`/issues?limit=20&projectId=${projectId}&${filter}`)
        assert(page.items.length)
      }
    } catch (e) {
      error = e instanceof ClientError ? e.code : 'invalid-response'
    }
    return { i, kind, query: kind === 'search' ? query : undefined, error, ms: Math.ceil(performance.now() - begin) }
  }
  const warm = await parallel(workload.warmup, 8, sample)
  out({ warmupFailures: warm.filter((w) => w.error).length })
  const events = new Map<string, number>(),
    sent = new Map<string, number>()
  const stop = new AbortController()
  const response = await fetch(baseUrl + '/api/v2/stream', {
    headers: { authorization: 'Bearer ' + admin.token, 'x-workspace-id': workspace.id },
    signal: stop.signal,
  })
  assert.equal(response.status, 200)
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  const consume = (async () => {
    let partial = ''
    while (!stop.signal.aborted) {
      const { done, value } = await reader.read()
      if (done) break
      const lines = (partial + value).split('\n')
      partial = lines.pop()!
      for (const line of lines)
        if (line.startsWith('data: ')) {
          const event = JSON.parse(line.slice(6))
          if (event.action === 'issue.updated' && sent.has(event.issueId))
            events.set(event.issueId, performance.now() - sent.get(event.issueId)!)
        }
    }
  })().catch((e) => {
    if (!stop.signal.aborted) throw e
  })
  const [calls, messages] = await Promise.all([
    parallel(workload.samples, 8, sample),
    parallel(live.length, 8, async (i) => {
      const { b, message, run } = live[i]!
      sent.set(run.issueId, performance.now())
      await admin.patch('/issues/' + run.issueId, { priority: 'High' })
      const begin = performance.now()
      const updated = await b.self.patch<{ version: number }>(b.messages + '/' + message.id, {
        version: message.version,
        action: 'append',
        text: 'sample-' + i,
      })
      message.version = updated.version
      const feed = await admin.get<Page<{ id: string; text: string }>>(b.messages + '?after=10000')
      const matches = feed.items.filter((m) => m.id === message.id && m.text === 'sample-' + i)
      return {
        i,
        kind: 'message',
        ms: Math.ceil(performance.now() - begin),
        error: matches.length === 1 ? undefined : 'missing-or-duplicate',
      }
    }),
  ])
  for (let i = 0; i < 50 && events.size < sent.size; i++) await delay(100)
  stop.abort()
  await consume
  const sse = [...sent.keys()].map((id, i) => ({
    i,
    kind: 'event',
    ms: Math.ceil(events.get(id) ?? 5000),
    error: events.has(id) ? undefined : 'missing',
  }))
  const measurements = [...calls, ...messages, ...sse]
  for (const row of measurements) out(row)
  let passed = true
  for (const [kind, target] of Object.entries({
    read: 300,
    update: 300,
    search: 1000,
    bot: 500,
    activity: 500,
    message: 1000,
    event: 2000,
  })) {
    const rows = measurements.filter((m) => m.kind === kind).sort((a, b) => a.ms - b.ms)
    const failures = rows.filter((m) => m.error).length,
      p95 = rows[Math.ceil(rows.length * 0.95) - 1]!.ms,
      max = rows.at(-1)!.ms
    const ok = !failures && (kind === 'event' ? max : p95) < target
    out({ kind, count: rows.length, p95, max, failures, target, ok })
    passed &&= ok
  }
  await check()
  await parallel(50, 6, async (i) => {
    const { b, message, run, credential } = live[i]!
    await b.self.patch(b.messages + '/' + message.id, { version: message.version, action: 'finish', text: 'complete' })
    await b.self.post(`/runs/${run.id}/finish`, { credential, summary: 'done' })
  })
  out({ syntheticOnly: true, thresholdsMet: passed, release: false })
}
try {
  await run()
} catch (e) {
  console.error(
    'Error: load ' + (e instanceof ClientError ? e.code : e instanceof Error ? e.message.split('\n')[0] : 'failed'),
  )
  process.exitCode = 1
} finally {
  await db.end()
}
