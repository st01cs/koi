import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { once } from 'node:events'
import { Client } from 'pg'
import { Client as Koi, type UpgradePlan } from '../packages/sdk/index.ts'
import { legacyModules, migrations } from './migrations.ts'

const cluster = new URL(process.env.KOI_TEST_ADMIN_URL!)
const app = new URL(process.env.DATABASE_URL!)
assert.equal(cluster.hostname, '127.0.0.1')
assert.equal(app.host, cluster.host)
assert.equal(app.username, 'app')
const name = 'legacy_' + randomUUID().replaceAll('-', '')
const admin = new Client({ connectionString: cluster.href })
await admin.connect()
cluster.pathname = app.pathname = '/' + name
const db = new Client({ connectionString: cluster.href })
const digest = (s: string) => createHash('sha256').update(s).digest('hex')
const token = randomUUID()
const owner = randomUUID(),
  shared = randomUUID(),
  orphan = randomUUID(),
  archived = randomUUID(),
  missing = randomUUID()
const env = {
  ...process.env,
  DATABASE_URL: app.href,
  ADMIN_DATABASE_URL: cluster.href,
  KOI_LEGACY_COPY_URL: cluster.href,
}
const run = (entry: string) => execFileSync(process.execPath, [`dist/${entry}.js`], { env, encoding: 'utf8' })
await admin.query(`create database ${name}`)
try {
  await db.connect()
  await db.query(
    `create table migrations(name text primary key,hash text not null,applied_at timestamptz default now())`,
  )
  for (const module of legacyModules) {
    const file = module + '/schema.sql'
    const sql = await readFile(file, 'utf8')
    await db.query(sql)
    await db.query('insert into migrations(name,hash) values ($1,$2)', [file, digest(sql)])
  }
  const {
    rows: [a, b],
  } = await db.query(`insert into spaces(name) values('A'),('B') returning id,system_id`)
  await db.query(
    `insert into members(workspace_id,actor_id,name,type,role) values
    ($1,$2,'Owner','human','admin'),($1,$3,'Service','agent','admin'),($1,$4,'System','agent','member'),
    ($1,$5,'Atlas','agent','admin'),($6,$5,'Other private name','agent','member'),($6,$7,'Service B','agent','admin'),
    ($1,$8,'Absent profile','agent','member')`,
    [a.id, owner, a.system_id, archived, shared, b.id, b.system_id, missing],
  )
  await db.query(
    `insert into agent_profiles(id,name,state,maintainer_ids) values
    ($1,'Private name','archived',array[$3::uuid]),($2,'Private profile','suspended',array[$3::uuid]),($4,'Orphan','active',array[$3::uuid])`,
    [archived, shared, owner, orphan],
  )
  await db.query(
    `insert into credentials(digest,actor_id,space_id,scope,expires_at) values($1,$2,$3,'full',now()+interval '1 hour')`,
    [digest(token), owner, a.id],
  )
  await db.query(
    `insert into au_jobs(workspace_id,issue_id,project_id,agent_id,requirements) values($1,uuidv7(),uuidv7(),uuidv7(),'{}')`,
    [a.id],
  )
  await db.query(`update members set status='suspended' where actor_id=$1`, [archived])
  await db.query(
    `insert into au_jobs(workspace_id,issue_id,project_id,agent_id,requirements,status,until_at)
    values($1,uuidv7(),uuidv7(),$2,'{}','leased',now()+interval '1 hour')`,
    [a.id, shared],
  )
  await db.query(
    `insert into au_hooks(workspace_id,project_id,creator_id,name,direction,events)
    values($1,uuidv7(),$2,'missing','in','{}'),($1,uuidv7(),$3,'human','out','{}')`,
    [a.id, randomUUID(), owner],
  )
  await db.query(
    `insert into au_rules(workspace_id,project_id,creator_id,name,trigger,action,condition)
    values($1,uuidv7(),$2,'missing','updated','comment','{}')`,
    [a.id, randomUUID()],
  )
  // PostgreSQL freezes the original column list at view creation, before additive migrations.
  await db.query('create temp view legacy_rules as select * from au_rules')
  async function snapshot() {
    const result = []
    for (const table of ['members', 'agent_profiles', 'credentials', 'au_jobs', 'au_hooks', 'legacy_rules', 'events']) {
      result.push(
        (await db.query(`select md5(string_agg(r::text,'' order by r::text)) as stamp from ${table} r`)).rows[0].stamp,
      )
    }
    return result
  }
  const before = await snapshot()
  const report = JSON.parse(run('preflight')) as { blocked: boolean; plans: UpgradePlan[]; orphanProfiles: string[] }
  assert.deepEqual(JSON.parse(run('preflight')), report)
  assert.deepEqual(report.orphanProfiles, [orphan])
  assert.equal(report.blocked, true)
  const plan = report.plans.find((p) => p.workspaceId === a.id)!
  const other = report.plans.find((p) => p.workspaceId === b.id)!
  assert.equal(plan.status, 'blocked')
  assert.equal(plan.totals.activeRuns, 0)
  assert.equal(plan.totals.dispatchLeases, 1)
  assert(plan.findings.some((f) => f.code === 'DISPATCH_LEASES' && f.severity === 'blocker'))
  assert.equal(plan.findings.find((f) => f.code === 'ORPHAN_REFERENCE')?.count, 3)
  assert(plan.identities.some((i) => i.action === 'split' && i.actorId === shared && i.state === 'suspended'))
  assert(plan.identities.some((i) => i.action === 'preserve' && i.actorId === archived && i.state === 'archived'))
  assert(plan.identities.some((i) => i.action === 'system' && i.actorId === a.system_id))
  assert(other.findings.some((f) => f.code === 'MISSING_MAINTAINER'))
  for (const code of ['ORPHAN_REFERENCE', 'MISSING_PROFILE', 'PRIVILEGED_ROLE'])
    assert(plan.findings.some((f) => f.code === code))
  assert(!JSON.stringify(plan).includes('private') && !JSON.stringify(plan).includes(b.id))
  assert.deepEqual(await snapshot(), before)
  assert.match(run('migrate'), /applied apps\/api\/bot-foundation/)
  assert.equal(run('migrate').match(/unchanged /g)?.length, migrations.length)
  assert.equal((await db.query('select from bots')).rowCount, 0)
  assert.deepEqual((await db.query('select archived,effective_at from au_rules')).rows, [
    { archived: false, effective_at: null },
  ])
  assert.deepEqual(await snapshot(), before)
  console.log(
    JSON.stringify({
      legacy: 7,
      after: migrations.length,
      unchanged: true,
      orphanProfiles: report.orphanProfiles.length,
      findings: plan.findings,
      other: other.findings,
    }),
  )
  assert.match(
    execFileSync(process.execPath, ['dist/worker.js'], {
      env: { ...env, KOI_UPGRADE_MODE: 'preflight' },
      encoding: 'utf8',
      timeout: 5000,
    }),
    /Worker disabled/,
  )
  const server = spawn(process.execPath, ['dist/api.js'], {
    env: {
      DATABASE_URL: app.href,
      BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
      KOI_UPGRADE_MODE: 'preflight',
      PORT: '0',
      HOST: '127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  try {
    const [chunk] = await once(server.stdout, 'data', { signal: AbortSignal.timeout(10000) })
    const baseUrl = String(chunk)
      .trim()
      .match(/^API (http:\/\/127\.0\.0\.1:\d+)$/)?.[1]
    assert(baseUrl, 'Expected local API')
    const client = new Koi({ baseUrl, token, workspace: a.id })
    assert.equal((await client.capabilities()).legacyWrites, false)
    assert.deepEqual(await client.verifyUpgradePlan(plan.planId), plan)
    for (const route of ['/agents', '/workspaces', '/issues', '/bindings/' + randomUUID() + '/poll'])
      await assert.rejects(client.post(route, {}), { status: 409, code: 'LEGACY_WRITE_DISABLED' })
    await assert.rejects(client.get('/channel'), { status: 409, code: 'LEGACY_WRITE_DISABLED' })
    assert.deepEqual(await snapshot(), before)
    await db.query(`update members set role='member' where workspace_id=$1 and actor_id=$2`, [a.id, shared])
    await assert.rejects(client.verifyUpgradePlan(plan.planId), { status: 409, code: 'UPGRADE_PLAN_STALE' })
    const revised = await client.upgradePlan()
    assert.deepEqual(revised.totals, plan.totals)
    assert.notEqual(revised.planId, plan.planId)
    assert.deepEqual(await client.verifyUpgradePlan(revised.planId), revised)
    await db.query(`update au_jobs set until_at=until_at+interval '1 hour' where status='leased'`)
    await assert.rejects(client.verifyUpgradePlan(revised.planId), { status: 409, code: 'UPGRADE_PLAN_STALE' })
    const renewed = await client.upgradePlan()
    await db.query(`update au_hooks set enabled=false`)
    await assert.rejects(client.verifyUpgradePlan(renewed.planId), { status: 409, code: 'UPGRADE_PLAN_STALE' })
    console.log(
      JSON.stringify({
        frozen: true,
        legacyWrites: 'rejected',
        runner: 'rejected',
        sameCountsDrift: 'rejected',
        refresh: 'verified',
      }),
    )
  } finally {
    if (server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, 'exit')
      server.kill()
      await stopped
    }
  }
} finally {
  await db.end()
  await admin.query(`drop database ${name}`)
  await admin.end()
}
