import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { Client } from 'pg'
import type { UpgradePlan } from '../packages/contracts/index.ts'
import { legacyModules } from './migrations.ts'

// Called after migrate by verify-koi. Never seed the instance used by the API or Worker.
const cluster = URL.parse(process.env.KOI_TEST_ADMIN_URL ?? '')
const app = URL.parse(process.env.DATABASE_URL ?? '')
assert(cluster && app && cluster.hostname === '127.0.0.1' && cluster.port && cluster.port !== '5432')
for (const url of [cluster, app]) {
  assert(
    url.protocol === 'postgresql:' &&
      url.host === cluster.host &&
      url.pathname === '/postgres' &&
      !url.search &&
      !url.hash,
  )
}
assert(cluster.username === 'admin' && app.username === 'app' && app.password)
const name = 'koi_upgrade_' + randomUUID().replaceAll('-', '')
const admin = new Client({ connectionString: cluster.href })
cluster.pathname = app.pathname = '/' + name
const env = {
  ...process.env,
  ADMIN_DATABASE_URL: cluster.href,
  DATABASE_URL: app.href,
  KOI_LEGACY_COPY_URL: cluster.href,
  KOI_APPROVED_COPY: name,
  KOI_UPGRADE_MODE: 'preflight',
}
const db = new Client({ connectionString: cluster.href })
const digest = (s: string) => createHash('sha256').update(s).digest('hex')
const owner = randomUUID(),
  other = randomUUID(),
  shared = randomUUID(),
  local = randomUUID(),
  archived = randomUUID()
const marker = randomUUID()
function run(file: string, args: string[] = [], code?: string, approved = name) {
  const result = spawnSync(process.execPath, [`dist/${file}.js`, ...args], {
    env: { ...env, KOI_APPROVED_COPY: approved },
    encoding: 'utf8',
    timeout: 30000,
  })
  if (file === 'bot-upgrade') {
    const output = result.stdout + result.stderr
    assert(!output.includes(marker) && !output.includes(digest(marker)) && !output.includes('postgresql://'))
  }
  assert.equal(result.status, code ? 1 : 0, `${file} ${args[0] ?? ''} expected ${code ?? 'success'}`)
  if (code) assert.deepEqual(JSON.parse(result.stderr), { code })
  return result.stdout
}
async function snapshot(tables: string[]) {
  const result = []
  for (const table of tables) {
    const { rows } = await db.query(`select md5(string_agg(t::text,'' order by t::text)) as stamp from ${table} t`)
    result.push(rows[0].stamp)
  }
  return result
}
async function check() {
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
    `insert into members(workspace_id,actor_id,name,type,role,project_only) values
    ($1,$2,'A owner','human','admin',false),($3,$4,'B owner','human','admin',false),
    ($1,$5,'Service A','agent','admin',false),($3,$6,'Service B','agent','admin',false),
    ($1,$7,'System','agent','member',false),($1,$8,'Archived','agent','member',false),
    ($1,$9,'Split A','agent','member',true),($3,$9,'Split B','agent','viewer',false)`,
    [a.id, owner, b.id, other, a.system_id, b.system_id, local, archived, shared],
  )
  await db.query(`update members set capabilities='{sql}',capacity=2 where workspace_id=$1 and actor_id=$2`, [
    a.id,
    shared,
  ])
  await db.query(`update members set status='suspended' where workspace_id=$1 and actor_id=$2`, [b.id, shared])
  await db.query(
    `insert into agent_profiles(id,name,description,state,maintainer_ids) values
    ($1,'Local','Local description','active',array[$4::uuid]),($2,'Archived','','archived',array[$4::uuid]),
    ($3,'Shared',$6,'active',array[$4::uuid,$5::uuid])`,
    [local, archived, shared, owner, other, marker],
  )
  await db.query(
    `insert into credentials(digest,actor_id,space_id,scope,expires_at)
    select actor_id::text,actor_id,workspace_id,'full',now()+interval '1 hour' from members where workspace_id=$1`,
    [a.id],
  )
  const {
    rows: [p, denied],
  } = await db.query(
    `insert into projects(workspace_id,key,name,statuses,transitions) values
    ($1,'OK','Allowed','{Open}','{}'),($1,'NO','Denied','{Open}','{}') returning id`,
    [a.id],
  )
  await db.query(`update project_roles set role='member' where project_id=$1 and actor_id=$2`, [p.id, shared])
  const {
    rows: [issue],
  } = await db.query(
    `insert into issues(workspace_id,key,project_id,title,type,status,priority,assignee_id,assignment,rank)
    values($1,'OK-1',$2,'Synthetic','task','Open','medium',$3,'accepted',1) returning id`,
    [a.id, p.id, shared],
  )
  await db.query(
    `insert into jira_jobs(workspace_id,project_id,actor_id,source,mode,origin,options,status,phase)
    values($1,$2,$3,'cloud','csv','fixture',$4,'completed','done')`,
    [a.id, p.id, owner, { mapping: { identities: { legacy: shared, human: owner } } }],
  )
  await db.query(
    `insert into records(workspace_id,issue_id,actor_id,kind,data) values($1,$2,$3,'submission','{"status":"open"}')`,
    [a.id, issue.id, shared],
  )
  await db.query(
    `insert into runs(workspace_id,issue_id,actor_id,status,lease_until,revision) values($1,$2,$3,'completed',now(),1)`,
    [a.id, issue.id, shared],
  )
  await db.query(
    `insert into events(workspace_id,issue_id,actor_id,action,data) values($1,$2,$3,'issue.assigned','{}')`,
    [a.id, issue.id, shared],
  )
  await db.query(
    `with runner as (insert into au_runners(workspace_id,name,capacity) values($1,'Runner',1) returning id)
    insert into au_bindings(workspace_id,runner_id,agent_id,project_id,adapter,requirements,status,key_hash,pair_hash)
    select $1,id,$2,$3,'mock','{}','paired',$4,$4 from runner`,
    [a.id, shared, p.id, digest(marker)],
  )
  await db.query(
    `insert into au_jobs(workspace_id,issue_id,project_id,agent_id,requirements,status,until_at)
    values($1,$2,$3,$4,'{}','leased',now()+interval '1 hour')`,
    [a.id, issue.id, p.id, shared],
  )
  function preview() {
    const { plans } = JSON.parse(run('preflight')) as { plans: UpgradePlan[] }
    return plans.flatMap((p) => ['--plan', p.planId])
  }
  const leased = preview()
  await db.query(`update au_jobs set status='queued'`)
  const plans = preview()
  await db.query(`update runs set status='running'`)
  const running = preview()
  run('migrate')
  run('bot-upgrade', ['apply', ...plans], 'ISOLATED_COPY_REQUIRED', '')
  run('bot-upgrade', ['apply'], 'EXPECTED_COMMAND_AND_PLANS')
  run('bot-upgrade', ['apply', ...plans.slice(0, 2)], 'ALL_PLANS_REQUIRED')
  run('bot-upgrade', ['apply', ...running], 'UPGRADE_BLOCKED')
  await db.query(`update runs set status='completed'`)
  await db.query(`update au_jobs set status='leased'`)
  run('bot-upgrade', ['apply', ...leased], 'UPGRADE_BLOCKED')
  await db.query(`update au_jobs set status='queued'`)
  run('bot-upgrade', ['apply', ...leased], 'UPGRADE_PLAN_STALE')
  await db.query(`update members set role='admin' where workspace_id=$1 and actor_id=$2`, [b.id, shared])
  run('bot-upgrade', ['apply', ...plans], 'UPGRADE_PLAN_STALE')
  await db.query(`update members set role='viewer' where workspace_id=$1 and actor_id=$2`, [b.id, shared])
  const orphan = randomUUID()
  await db.query(`insert into agent_profiles(id,name,maintainer_ids) values($1,'Orphan',array[$2::uuid])`, [
    orphan,
    owner,
  ])
  run('bot-upgrade', ['apply', ...plans], 'UPGRADE_BLOCKED')
  await db.query(`delete from agent_profiles where id=$1`, [orphan])
  await db.query(
    `insert into records(workspace_id,issue_id,actor_id,kind,data) values
    ($1,$2,$3,'decision',$4),($1,$2,$3,'decision',$5)`,
    [a.id, issue.id, owner, { status: 'open', toId: shared }, { status: 'resolved', toId: shared }],
  )
  const history = ['agent_profiles', 'runs']
  const all = [
    ...history,
    'records',
    'spaces',
    'members',
    'bots',
    'actor_handles',
    'legacy_identity_map',
    'credentials',
    'project_roles',
    'issues',
    'events',
    'audit',
    'au_seen',
    'au_bindings',
    'au_jobs',
    'jira_jobs',
  ]
  const before = await snapshot(all)
  // Fail the second workspace switch, after the first workspace has written its receipt.
  await db.query('create unique index interrupt on spaces(bot_model) where bot_model')
  run('bot-upgrade', ['apply', ...plans], 'UPGRADE_FAILED')
  assert.deepEqual(await snapshot(all), before)
  await db.query('drop index interrupt')
  const applied = JSON.parse(run('bot-upgrade', ['apply', ...plans]))
  assert.equal(applied.applied, true)
  assert.equal(applied.verified, true)
  assert.deepEqual(await snapshot(history), before.slice(0, history.length))
  const after = await snapshot(all)
  for (const command of ['apply', 'verify'])
    assert.deepEqual(JSON.parse(run('bot-upgrade', [command, ...plans])), { ...applied, applied: false })
  assert.deepEqual(await snapshot(all), after)
  const { rows: mapped } =
    await db.query(`select l.workspace_id,legacy_actor_id,bot_id,name,role,status,capabilities,project_only,capacity,state,description,maintainer_ids
    from legacy_identity_map l join members m on m.workspace_id=l.workspace_id and m.actor_id=l.bot_id
    join bots b on b.workspace_id=l.workspace_id and b.actor_id=l.bot_id where b.kind='ordinary'`)
  assert.equal(mapped.length, 4)
  const preserved = mapped.find((r) => r.legacy_actor_id === local)
  assert.equal(preserved.bot_id, local)
  assert.equal(preserved.description, 'Local description')
  assert.equal(preserved.name, 'System')
  const retired = mapped.find((r) => r.legacy_actor_id === archived)
  assert.equal(retired.state, 'archived')
  assert.equal(retired.status, 'suspended')
  const left = mapped.find((r) => r.workspace_id === a.id && r.legacy_actor_id === shared)
  const right = mapped.find((r) => r.workspace_id === b.id && r.legacy_actor_id === shared)
  assert.equal(new Set([left.bot_id, right.bot_id, shared]).size, 3)
  assert.deepEqual(
    [left.name, left.role, left.status, left.capabilities, left.capacity, left.project_only, left.maintainer_ids],
    ['Split A', 'member', 'active', ['sql'], 2, true, [owner]],
  )
  assert.deepEqual(
    [right.name, right.role, right.state, right.maintainer_ids],
    ['Split B', 'viewer', 'suspended', [other]],
  )
  assert(!left.description && !right.description)
  assert.deepEqual(
    (await db.query('select project_id,role from project_roles where actor_id=$1 order by role', [left.bot_id])).rows,
    [
      { project_id: p.id, role: 'member' },
      { project_id: denied.id, role: 'none' },
    ],
  )
  assert.deepEqual((await db.query('select assignee_id,assignment,revision,status from issues')).rows, [
    { assignee_id: left.bot_id, assignment: 'accepted', revision: 1, status: 'Open' },
  ])
  assert.deepEqual((await db.query(`select options#>'{mapping,identities}' as ids from jira_jobs`)).rows, [
    { ids: { legacy: left.bot_id, human: owner } },
  ])
  assert.deepEqual((await db.query(`select actor_id,data from records where kind='submission'`)).rows, [
    { actor_id: shared, data: { status: 'open' } },
  ])
  assert.deepEqual((await db.query(`select data from records where kind='decision' order by data->>'status'`)).rows, [
    { data: { status: 'open', toId: left.bot_id } },
    { data: { status: 'resolved', toId: shared } },
  ])
  assert.deepEqual((await db.query('select actor_id from credentials')).rows, [{ actor_id: owner }])
  assert.equal(
    (await db.query(`select from au_bindings where status='revoked' and key_hash is null and pair_hash is null`))
      .rowCount,
    1,
  )
  assert.equal((await db.query(`select from au_jobs where status='revoked' and until_at is null`)).rowCount, 1)
  assert.equal(
    (await db.query(`select from events e join au_seen s on s.event_id=e.id where e.actor_id=$1`, [shared])).rowCount,
    1,
  )
  assert.equal(
    (
      await db.query(`select from spaces s join members m on m.actor_id=s.system_id and m.workspace_id=s.id
    where s.bot_model and m.type='agent' and m.role='none' and m.status='suspended'`)
    ).rowCount,
    2,
  )
  assert.equal(
    (
      await db.query(`select from bots b join members m using(workspace_id,actor_id) join actor_handles h using(workspace_id,actor_id)
    where b.kind='automation' and m.role='member' and m.status='active' and b.state='active' and h.username='automation'`)
    ).rowCount,
    2,
  )
  assert.equal((await db.query('select from actor_handles')).rowCount, 8)
  const reader = new Client({ connectionString: env.DATABASE_URL })
  await reader.connect()
  try {
    await reader.query('begin')
    await reader.query(`select set_config('app.workspace_id',$1,true),set_config('app.actor_id',$2,true)`, [
      a.id,
      left.bot_id,
    ])
    assert.deepEqual((await reader.query(`select id from projects`)).rows, [{ id: p.id }])
    assert.deepEqual(
      (await reader.query(`select bot_id from legacy_identity_map where legacy_actor_id=$1`, [shared])).rows,
      [{ bot_id: left.bot_id }],
    )
    await reader.query('rollback')
  } finally {
    await reader.end()
  }
  await db.query(`update project_roles set role='member' where actor_id=$1 and project_id=$2`, [left.bot_id, denied.id])
  run('bot-upgrade', ['verify', ...plans], 'VERIFY_FAILED')
  run('bot-upgrade', ['apply', ...plans], 'VERIFY_FAILED')
  console.log(
    JSON.stringify({
      legacy: legacyModules.length,
      blocked: true,
      stale: true,
      rollback: true,
      verified: true,
      retry: true,
      driftRejected: true,
      projectDenialAndTenantIsolation: true,
      mappings: mapped.length,
    }),
  )
}
await admin.connect()
try {
  await admin.query(`create database ${name}`)
  try {
    await check()
  } finally {
    await db.end()
    await admin.query(`drop database ${name}`)
  }
} finally {
  await admin.end()
}
