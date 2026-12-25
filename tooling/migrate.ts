import { drizzle } from 'drizzle-orm/node-postgres'
import { pgTable, text } from 'drizzle-orm/pg-core'
import { eq } from 'drizzle-orm'
import { Pool } from 'pg'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { getMigrations } from 'better-auth/db/migration'
import { migrations, migrationSql } from './migrations.ts'
import { env, authConfig } from '../apps/api/config.ts'
const pool = new Pool({ connectionString: env('ADMIN_DATABASE_URL') })
const url = new URL(env('DATABASE_URL'))
if (url.username !== 'app' || !url.password) throw Error('DATABASE_URL must use dedicated app role and password')
const db = await pool.connect()
const history = pgTable('migrations', { name: text().primaryKey(), hash: text().notNull() })
const orm = drizzle(db)
try {
  await db.query(`select pg_advisory_lock(715103)`)
  if (!(await db.query("select 1 from pg_roles where rolname='app'")).rowCount) {
    const { rows } = await db.query('select quote_literal($1) as password', [decodeURIComponent(url.password)])
    await db.query(`create role app login nosuperuser nobypassrls password ${rows[0].password}`)
  }
  if ((await db.query("select from pg_roles where rolname='app' and (rolsuper or rolbypassrls)")).rowCount)
    throw Error('Unsafe application role')
  await db.query(
    `revoke create on schema public from public;create schema if not exists pgboss authorization app;create table if not exists migrations(name text primary key, hash text not null, applied_at timestamptz default now())`,
  )
  const { runMigrations } = await getMigrations({ ...authConfig, database: pool })
  await runMigrations()
  for (const mod of migrations) {
    const file = mod + '/schema.sql'
    if (!existsSync(file)) throw Error(`Missing migration ${file}`)
    const sql = await migrationSql(file),
      hash = createHash('sha256').update(sql).digest('hex')
    const [prev] = await orm.select().from(history).where(eq(history.name, file))
    if (prev) {
      if (prev.hash !== hash) throw Error(`Migration changed: ${file}`)
      console.log('unchanged', file)
      continue
    }
    await db.query('begin')
    await db.query(sql)
    await orm.insert(history).values({ name: file, hash })
    await db.query('commit')
    console.log('applied', file)
  }
  await db.query(
    `begin;grant usage on schema public to app; grant select,insert,update,delete on all tables in schema public to app; grant usage on all sequences in schema public to app; revoke all on migrations from app; revoke delete on agent_profiles from app; revoke update,delete on events,content_revisions,content_sections from app; revoke insert,update,delete on audit,document_versions from app; revoke update,delete on spaces from app;`,
  )
  await db.query(`revoke update,delete on bots,agent_configs from app;
                  revoke update,delete on bot_home_versions from app; revoke delete on bot_home_proposals from app;
 revoke update,delete on agent_placements, runner_links from app;
 grant update(state,paused_until,is_default,background,daily_runs,scope_id,workspace_scope_until,scope_requested_by,scope_approved_by) on agent_placements to app;
 grant update(state,paused_until) on runner_links to app;
 revoke update,delete on agent_config_revisions from app; revoke delete on routing_devices, routing_connections, routing_bindings, routing_budgets from app;
 revoke update,delete on bot_memory_erasures,bot_memory_history from app;
 grant update(state,username,description,maintainer_ids,version) on bots to app; revoke insert,update,delete on legacy_identity_map from app`)
  const { rows } = await db.query(
    `select table_name from information_schema.columns where table_schema='public' and column_name='workspace_id'`,
  )
  for (const { table_name: t } of rows) {
    if (!/^[a-z_]+$/.test(t)) throw Error(t)
    let cond = 'workspace_id=tenant()'
    if (['projects', 'issues', 'records', 'events', 'audit', 'document_versions'].includes(t)) {
      const key = t === 'projects' ? 'id' : 'project_id'
      cond += ` and not exists(select from project_roles p where p.actor_id=principal() and p.project_id=${t}.${key} and p.role='none')`
    }
    if (t === 'runs') cond += ' and exists(select from issues i where i.id=runs.issue_id)'
    if (t === 'receipts' || t === 'confirmations') cond += ' and actor_id=principal()'
    await db.query(
      `alter table ${t} enable row level security;drop policy if exists isolated on ${t};create policy isolated on ${t} to app using (${cond}) with check (${cond})`,
    )
  }
  await db.query(`commit`)
} finally {
  db.release(true)
  await pool.end()
}
