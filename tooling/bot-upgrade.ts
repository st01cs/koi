import { createHash, randomUUID } from 'node:crypto'
import { Pool, type PoolClient } from 'pg'
import { inspectPlan } from '../apps/api/preflight/plan.ts'
import { planIdSchema, type UpgradePlan } from '../packages/contracts/index.ts'
import { legacyFacts, migrationSql, migrations } from './migrations.ts'

class Refusal extends Error {}

function input() {
  const [command, ...args] = process.argv.slice(2)
  const plans = new Set<string>()
  for (let i = 0; i < args.length; i += 2) {
    const id = planIdSchema.safeParse(args[i + 1])
    if (args[i] !== '--plan' || !id.success || plans.has(id.data)) throw new Refusal('INVALID_PLAN')
    plans.add(id.data)
  }
  if ((command !== 'apply' && command !== 'verify') || !plans.size) throw new Refusal('EXPECTED_COMMAND_AND_PLANS')
  const url = URL.parse(process.env.KOI_LEGACY_COPY_URL ?? '')
  if (
    process.env.KOI_UPGRADE_MODE !== 'preflight' ||
    !url ||
    url.protocol !== 'postgresql:' ||
    url.hostname !== '127.0.0.1' ||
    !url.port ||
    url.port === '5432' ||
    url.search ||
    url.hash ||
    !url.username ||
    url.username === 'app' ||
    !/^\/(legacy|koi_upgrade)_[a-z0-9_]+$/.test(url.pathname) ||
    process.env.KOI_APPROVED_COPY !== url.pathname.slice(1)
  )
    throw new Refusal('ISOLATED_COPY_REQUIRED')
  return { command, plans, connectionString: url.href }
}

async function lockCopy(db: PoolClient) {
  await db.query(`set local search_path=public,pg_temp; set local lock_timeout='5s';
    select pg_advisory_xact_lock(715103);
    lock table migrations,spaces,members,agent_profiles,credentials,confirmations,project_roles,issues,records,"user",
      bots,actor_handles,legacy_identity_map,runs,au_runners,au_bindings,au_jobs,au_rules,au_hooks,
      au_history,au_deliveries,au_seen,jira_jobs,events,agent_configs in share row exclusive mode`)
  const history = await db.query('select name,hash from migrations')
  if (history.rowCount !== migrations.length) throw new Refusal('MIGRATION_MISMATCH')
  for (const module of migrations) {
    const name = module + '/schema.sql'
    const hash = createHash('sha256')
      .update(await migrationSql(name))
      .digest('hex')
    if (!history.rows.some((row) => row.name === name && row.hash === hash)) throw new Refusal('MIGRATION_MISMATCH')
  }
}

async function scope(db: PoolClient, id: string) {
  await db.query(
    `select set_config('app.workspace_id',$1::uuid::text,true),set_config('app.actor_id',system_id::text,true)
    from spaces where id=$1::uuid`,
    [id],
  )
}

async function validate(db: PoolClient, spaces: string[], approved: Set<string>) {
  const facts = await legacyFacts()
  const plans = []
  for (const id of spaces) {
    await scope(db, id)
    const plan = await inspectPlan(db, id, facts)
    if (!approved.has(plan.planId)) throw new Refusal('UPGRADE_PLAN_STALE')
    if (plan.status !== 'ready' || plan.identities.some((r) => r.action === 'review'))
      throw new Refusal('UPGRADE_BLOCKED')
    plans.push(plan)
  }
  // B0 also reports profiles with no workspace. No individual plan can see these.
  const unresolved = await db.query(`select 1 where
    exists(select from agent_profiles p where not exists(select from members where actor_id=p.id and type='agent'))
    or exists(select from members m join agent_profiles p on p.id=m.actor_id
      where m.type='agent' and not exists(select from members h where h.workspace_id=m.workspace_id
        and h.actor_id=any(p.maintainer_ids) and h.status='active' and h.type='human' and h.role in ('member','admin')))
    or exists(select from members m join "user" u on u.id::text=m.actor_id::text where m.type='agent')
    or exists(select from members m join spaces s on s.system_id=m.actor_id where s.id<>m.workspace_id)
    or exists(select from members where type='bot' or status not in ('active','suspended') or role not in ('admin','member','viewer','none'))
    or exists(select from issues i join spaces s on s.id=i.workspace_id and i.assignee_id=s.system_id)
    or exists(select from au_history where status='pending') or exists(select from au_deliveries where status='pending')
    or exists(select from jira_jobs where status in ('running','reading'))`)
  if (unresolved.rowCount) throw new Refusal('UPGRADE_BLOCKED')
  return plans
}

async function apply(db: PoolClient, plan: UpgradePlan) {
  await scope(db, plan.workspaceId)
  await db.query(`delete from credentials c using members m
      where c.space_id=tenant() and m.workspace_id=tenant() and c.actor_id=m.actor_id and m.type='agent';
    update confirmations c set expires_at=now() from members m
      where c.workspace_id=tenant() and m.workspace_id=tenant() and c.actor_id=m.actor_id and m.type='agent' and c.expires_at>now();
    update au_runners set stopped=true where workspace_id=tenant();
    update au_bindings set status='revoked',key_hash=null,pair_hash=null,slots=0,expires_at=least(expires_at,now()) where workspace_id=tenant();
    update au_jobs set status='revoked',until_at=null,error='BOT_UPGRADE' where workspace_id=tenant() and status='queued';
    update au_rules set enabled=false where workspace_id=tenant();
    update au_hooks set enabled=false where workspace_id=tenant();
    insert into au_seen(event_id) select id from events where workspace_id=tenant() on conflict do nothing`)

  for (const { actorId, action, state } of plan.identities) {
    if (action === 'system') continue
    const id = action === 'split' ? randomUUID() : actorId
    const status = state === 'active' ? 'active' : 'suspended'
    if (action === 'split') {
      await db.query(
        `insert into members(actor_id,name,type,role,status,capabilities,project_only,capacity)
        select $2,name,'bot',role,$3,capabilities,project_only,capacity from members where workspace_id=tenant() and actor_id=$1`,
        [actorId, id, status],
      )
      await db.query(
        `insert into project_roles(project_id,actor_id,role)
        select project_id,$2,role from project_roles where workspace_id=tenant() and actor_id=$1`,
        [actorId, id],
      )
    } else {
      await db.query(`update members set type='bot',status=$2 where workspace_id=tenant() and actor_id=$1`, [
        actorId,
        status,
      ])
    }
    // Shared profile text is global. Only the local member name and capabilities have known provenance.
    await db.query(
      `insert into bots(actor_id,state,username,description,maintainer_ids)
      select $2::uuid,$3,'bot_'||left(md5($2::uuid::text),24),case when p.id=$2 then p.description else '' end,
        array(select actor_id from members where workspace_id=tenant() and actor_id=any(p.maintainer_ids)
          and type='human' and status='active' and role in ('member','admin') order by actor_id)
      from agent_profiles p where p.id=$1`,
      [actorId, id, state],
    )
    await db.query('insert into legacy_identity_map(legacy_actor_id,bot_id) values($1,$2)', [actorId, id])
  }
  await db.query(`update members set status='suspended',role='none',capabilities='{}' where workspace_id=tenant() and type='agent';
    update project_roles r set role='none' from members m where r.workspace_id=tenant() and m.workspace_id=tenant()
      and r.actor_id=m.actor_id and m.type='agent';
    with automation as (insert into members(name,type,role) values('Automation Bot','bot','member') returning actor_id)
      insert into bots(actor_id,state,kind,username) select actor_id,'active','automation','automation' from automation;
    insert into actor_handles(actor_id,username)
      select m.actor_id,coalesce(b.username,'human_'||left(md5(m.actor_id::text),24)) from members m
      left join bots b using(workspace_id,actor_id) where m.workspace_id=tenant() and m.type in ('human','bot');
    update issues i set assignee_id=m.bot_id from legacy_identity_map m where i.workspace_id=tenant() and m.workspace_id=tenant()
      and i.assignee_id=m.legacy_actor_id and m.legacy_actor_id<>m.bot_id;
    update records r set data=jsonb_set(r.data,'{toId}',to_jsonb(m.bot_id)) from legacy_identity_map m
      where r.workspace_id=tenant() and m.workspace_id=tenant() and m.legacy_actor_id<>m.bot_id
        and r.kind in ('notification','decision','blocker','approval','submission','handoff','review')
        and r.data->>'status'='open' and r.data->>'toId'=m.legacy_actor_id::text;
    update records r set data=jsonb_set(r.data,'{reviewerId}',to_jsonb(m.bot_id)) from legacy_identity_map m
      where r.workspace_id=tenant() and m.workspace_id=tenant() and m.legacy_actor_id<>m.bot_id
        and r.kind='submission' and r.data->>'status'='open' and r.data->>'reviewerId'=m.legacy_actor_id::text;
    update au_rules r set target_id=m.bot_id from legacy_identity_map m where r.workspace_id=tenant() and m.workspace_id=tenant()
      and r.target_id=m.legacy_actor_id and m.legacy_actor_id<>m.bot_id;
    update jira_jobs j set options=jsonb_set(options,'{mapping,identities}',(
      select coalesce(jsonb_object_agg(k,coalesce(to_jsonb(m.bot_id),v)),'{}')
      from jsonb_each(j.options#>'{mapping,identities}') as x(k,v) left join legacy_identity_map m
        on m.workspace_id=tenant() and v=to_jsonb(m.legacy_actor_id)))
      where j.workspace_id=tenant() and jsonb_typeof(options#>'{mapping,identities}')='object';
    update spaces set bot_model=true where id=tenant()`)
  const mapped = await db.query(`select from legacy_identity_map where workspace_id=tenant()`)
  if (mapped.rowCount !== plan.totals.targetBots) throw new Refusal('VERIFY_FAILED')
  const stamp = await verifyState(db)
  await db.query(`insert into events(action,actor_id,data) values('bot.upgrade.applied',principal(),$1)`, [
    { planId: plan.planId, stamp },
  ])
}

// A frozen-copy receipt, not a way to restore permissions after v2 writes.
async function verifyState(db: PoolClient) {
  const invalid = await db.query(`select 1 where
    exists(select from credentials c join members m on m.workspace_id=c.space_id and m.actor_id=c.actor_id
      where c.space_id=tenant() and m.type<>'human')
    or exists(select from members where workspace_id=tenant() and type='agent' and (role<>'none' or status<>'suspended'))
    or not exists(select from bots b join members m using(workspace_id,actor_id) join actor_handles h using(workspace_id,actor_id)
      where b.workspace_id=tenant() and b.kind='automation' and m.status='active' and b.state='active' and m.role='member'
        and h.username='automation' and h.protected_until is null)
    or exists(select from au_bindings where workspace_id=tenant() and (status<>'revoked' or key_hash is not null or pair_hash is not null))
    or exists(select from au_jobs where workspace_id=tenant() and status in ('queued','leased','running'))
    or exists(select from runs where workspace_id=tenant() and status in ('running','suspended'))
    or exists(select from bots b left join legacy_identity_map m on m.workspace_id=b.workspace_id and m.bot_id=b.actor_id
      where b.workspace_id=tenant() and b.kind='ordinary' and (m.bot_id is null or cardinality(maintainer_ids)=0))
    or exists(select from issues i join members m on m.workspace_id=i.workspace_id and m.actor_id=i.assignee_id
      where i.workspace_id=tenant() and m.type='agent')`)
  if (invalid.rowCount) throw new Refusal('VERIFY_FAILED')
  const hash = createHash('sha256')
  for (const table of [
    'members',
    'bots',
    'actor_handles',
    'legacy_identity_map',
    'project_roles',
    'issues',
    'records',
    'runs',
    'jira_jobs',
    'au_rules',
    'au_hooks',
    'au_seen',
    'au_runners',
    'au_bindings',
    'au_jobs',
    'agent_configs',
    'events',
  ]) {
    const { rows } =
      await db.query(`select encode(sha256(convert_to(string_agg(h,'' order by h),'UTF8')),'hex') as stamp from (
      select encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') h from ${table} t
      where workspace_id=tenant() ${table === 'events' ? "and action<>'bot.upgrade.applied'" : ''}) s`)
    hash.update(table).update(rows[0].stamp ?? '')
  }
  return hash.digest('hex')
}

async function upgrade(db: PoolClient, { command, plans }: ReturnType<typeof input>) {
  await lockCopy(db)
  const { rows } = await db.query<{ id: string; bot_model: boolean }>('select id,bot_model from spaces order by id')
  if (rows.length !== plans.size) throw new Refusal('ALL_PLANS_REQUIRED')
  const fresh = rows.every((s) => !s.bot_model)
  if (fresh && command === 'apply') {
    const checked = await validate(
      db,
      rows.map((s) => s.id),
      plans,
    )
    for (const plan of checked) await apply(db, plan)
  } else if (rows.some((s) => !s.bot_model)) throw new Refusal('NOT_UPGRADED')
  const results = []
  for (const { id } of rows) {
    await scope(db, id)
    const receipt = await db.query(
      `select data from events where workspace_id=tenant() and actor_id=principal() and action='bot.upgrade.applied'`,
    )
    if (receipt.rowCount !== 1 || !plans.delete(receipt.rows[0].data.planId)) throw new Refusal('UPGRADE_PLAN_STALE')
    if (receipt.rows[0].data.stamp !== (await verifyState(db))) throw new Refusal('VERIFY_FAILED')
    const { rows: mappings } = await db.query(
      `select legacy_actor_id as "legacyActorId",bot_id as "botId" from legacy_identity_map where workspace_id=tenant() order by legacy_actor_id`,
    )
    results.push({ workspaceId: id, mappings })
  }
  return { applied: fresh, verified: true, spaces: results }
}

async function main() {
  const options = input()
  const pool = new Pool({ connectionString: options.connectionString })
  const db = await pool.connect()
  try {
    await db.query('begin')
    const result = await upgrade(db, options)
    await db.query('commit')
    console.log(JSON.stringify(result))
  } catch (error) {
    await db.query('rollback')
    throw error
  } finally {
    db.release(true)
    await pool.end()
  }
}

main().catch((error) => {
  console.error(JSON.stringify({ code: error instanceof Refusal ? error.message : 'UPGRADE_FAILED' }))
  process.exitCode = 1
})
