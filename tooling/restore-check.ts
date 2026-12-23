import { Pool } from 'pg'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { env } from '../apps/api/config.ts'
import assert from 'node:assert/strict'
assert(['127.0.0.1', 'localhost'].includes(new URL(env('ADMIN_DATABASE_URL')).hostname))
assert(!process.env.FILE_ROOT)
const src = new Pool({ connectionString: env('ADMIN_DATABASE_URL') })
const name = 'restore_' + Date.now()
await src.query(`create database ${name}`)
const restored = new URL(env('ADMIN_DATABASE_URL'))
restored.pathname = '/' + name
const dst = new Pool({ connectionString: restored.href }),
  root = '.local/' + name
process.env.RESTORE_DATABASE_URL = restored.href
process.env.RESTORE_FILE_ROOT = root + '_files'
const ts = (...args: string[]) => execFileSync(process.execPath, ['--import', 'tsx', ...args], { stdio: 'inherit' })
ts('tooling/backup.ts', 'backup', root)
ts('tooling/backup.ts', 'restore', root)
const demo = JSON.parse(await readFile(process.env.DEMO_FILE ?? '.local/demo.json', 'utf8'))
for (const table of ['issues', 'jira_sources', 'members', 'records', 'audit', 'document_versions', 'files']) {
  const query = `select * from ${table} where workspace_id=$1 order by 1,2`
  const a = (await src.query(query, [demo.workspace])).rows,
    b = (await dst.query(query, [demo.workspace])).rows
  if (table === 'issues') assert(a.length > 0)
  assert.deepEqual(a, b)
  console.log(table, a.length, 'matched')
}
const permissions = 'select * from project_roles order by workspace_id,project_id,actor_id'
const roles = (await src.query(permissions)).rows
assert(roles.length > 0)
assert.deepEqual((await dst.query(permissions)).rows, roles)
console.log('project roles across isolated database matched', roles.length)
const { rows } = await dst.query('select * from files')
for (const r of rows) {
  const key = r.workspace_id + '/' + r.object_id
  assert.deepEqual(await readFile('.local/files/' + key), await readFile(process.env.RESTORE_FILE_ROOT + '/' + key))
}
console.log('attachment bytes matched', rows.length)
const runtime = new URL(env('DATABASE_URL'))
runtime.pathname = restored.pathname
process.env.DATABASE_URL = runtime.href
process.env.ADMIN_DATABASE_URL = restored.href
ts('tooling/migrate.ts')
ts('tooling/migrate.ts')
await src.end()
await dst.end()
