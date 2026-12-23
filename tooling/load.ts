import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import os from 'node:os'
import assert from 'node:assert/strict'
import { fixture, baseUrl } from './fixture.ts'
import { pool, env } from '../apps/api/config.ts'
import { transaction, scope } from '../apps/api/session.ts'
import type { Issue, Run, Page } from '../packages/sdk/index.ts'
import { setTimeout as delay } from 'node:timers/promises'
assert([baseUrl, env('DATABASE_URL')].every((u) => ['127.0.0.1', 'localhost'].includes(new URL(u).hostname)))
const n = Number(process.env.LOAD_ROWS ?? 100000)
assert([10000, 100000, 1000000].includes(n))
const output = (value: unknown) => console.log(JSON.stringify(value))
const f = await fixture('Synthetic load', 'L')
const { admin, project } = f
async function parallel<T>(count: number, width: number, action: (i: number) => Promise<T>) {
  let seq = 0
  const out: T[] = []
  await Promise.all(
    Array.from({ length: width }, async () => {
      while (seq < count) {
        const i = seq++
        out[i] = await action(i)
      }
    }),
  )
  return out
}
const dbVersion = (await pool.query('show server_version')).rows[0].server_version
output({
  environment: {
    cpu: os.cpus()[0]?.model,
    ram: os.totalmem(),
    os: os.platform(),
    arch: os.arch(),
    postgres: dbVersion,
    node: process.version,
  },
  workload: {
    issueCount: n,
    humans: '1 authenticated and 99 synthetic memberships',
    agents: 100,
    runnerSockets: 100,
    executions: 50,
    clients: 8,
    requests: 400,
    warmup: 40,
    ratios: '50% issue, 20% projects, 10% actors, 10% update, 10% search',
    network: 'loopback',
    note: 'synthetic preflight; no live provider processes',
  },
})
await transaction(async (db) => {
  await scope(db, f.workspace.id, f.owner.actor.id)
  await db.query(`insert into members(type,name,role) select 'human','QA-'||n,'member' from generate_series(1,99)n`)
  await db.query(
    `insert into issues(key,title,description,project_id,type,status,priority,rank,labels) select 'L-'||n,case when n%50=0 then '客户端同步 API ' when n%13=0 then '自定义组件 ' else '工程任务 Search ' end||n,'验证用例',$1,'Task','To Do',case when n%3=0 then 'High' else 'Medium' end,n,array['web'] from generate_series(1,$2::integer)n`,
    [project.id, n],
  )
  await db.query('update projects set counter=$1 where id=$2', [n, project.id])
})
const clients = await parallel(100, 6, async (i) => {
  const bot = await f.agent(`worker-${i}`)
  const { pairCode, bindingId } = await admin.post<{ bindingId: string; pairCode: string }>('/runners', {
    name: `runner-${i}`,
    adapter: 'codex',
    agentId: bot.actor.id,
    projectId: project.id,
  })
  const credential = randomBytes(32).toString('base64url')
  await bot.client.post(`/bindings/${bindingId}/pair`, { pairCode, credential, adapter: 'codex' })
  const socket = new WebSocket(baseUrl.replace(/^http/, 'ws') + '/api/v1/channel')
  await once(socket, 'open', { signal: AbortSignal.timeout(10000) })
  const poll = async () => {
    const p = once(socket, 'message', { signal: AbortSignal.timeout(10000) })
    socket.send(
      JSON.stringify({
        token: bot.token,
        workspace: f.workspace.id,
        binding: bindingId,
        body: { credential, environment: ['codex'], slots: 1 },
      }),
    )
    assert.equal(JSON.parse((await p)[0].data).status, 200)
  }
  await poll()
  const run = i < 50 ? await bot.client.post<Run>(`/issues/L-${i + 1}/start`, { claim: true }) : null
  return { socket, bot, poll, run }
})
let disconnected = 0
const keepAlive = setInterval(() => {
  for (const r of clients)
    r.poll().catch(() => {
      disconnected++
    })
}, 7000)
const active = async () => {
  const runs = await admin.get<Page<Run>>('/runs')
  return runs.items.filter((r) => r.status === 'running' && Date.parse(r.leaseUntil) > Date.now()).length
}
const expected = ['客户端', 'API', 'Search 99', '定义', '同步 API']
async function request(i: number) {
  const ref = 100 + ((i * 179) % (n - 100)),
    path = `/issues/L-${ref}`,
    category =
      i % 10 === 9 ? 'search' : i % 10 === 8 ? 'update' : i % 10 === 7 ? 'actors' : i % 10 >= 5 ? 'projects' : 'read'
  const start = performance.now()
  let error: string | undefined
  try {
    if (category === 'read') assert.equal((await admin.get<Issue>(path)).key, 'L-' + ref)
    else if (category === 'update') await admin.patch(path, { priority: 'High' })
    else if (category === 'search') {
      const term = expected[Math.floor(i / 10) % 5]!
      const r = await admin.get<Page<Issue>>(`/issues?limit=20&projectId=${project.id}&q=${encodeURIComponent(term)}`)
      assert(r.items.length)
    } else await admin.get('/' + category)
  } catch (e) {
    error = e instanceof Error ? e.message : 'failure'
  }
  return { i, category, ms: Math.round((performance.now() - start) * 10) / 10, error }
}
try {
  assert.equal(await active(), 50)
  await parallel(40, 8, request)
  const calls = await parallel(400, 8, request)
  for (const call of calls) output(call)
  for (const field of ['api', 'search']) {
    const group = calls.filter((r) => (r.category === 'search') === (field === 'search')).sort((a, b) => a.ms - b.ms)
    output({
      field,
      count: group.length,
      failures: group.filter((r) => r.error).length,
      p95: group[Math.ceil(group.length * 0.95) - 1]?.ms,
    })
  }
  output({ open: clients.filter((c) => c.socket.readyState === 1).length, active: await active(), disconnected })
  await delay(10)
} finally {
  clearInterval(keepAlive)
  await parallel(clients.length, 8, async (i) => {
    const r = clients[i]!
    r.socket.close()
    if (r.run) await r.bot.client.post(`/runs/${r.run.id}/cancel`, { reason: 'end preflight' })
  })
  await pool.end()
}
