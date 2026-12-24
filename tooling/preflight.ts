import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { Pool } from 'pg'
import { inspectPlan } from '../apps/api/preflight/plan.ts'
import { legacyModules, legacyFacts } from './migrations.ts'

const connectionString = process.env.KOI_LEGACY_COPY_URL
if (!connectionString) throw Error('Set KOI_LEGACY_COPY_URL to an isolated copy of the seven-migration database')
const pool = new Pool({ connectionString })
const db = await pool.connect()
try {
  await db.query('begin isolation level repeatable read read only')
  await db.query(`set local search_path=public,pg_temp; set local row_security=off`)
  const history = await db.query('select name,hash from migrations')
  if (history.rowCount !== legacyModules.length) throw Error('Expected exactly seven legacy migrations')
  for (const module of legacyModules) {
    const name = module + '/schema.sql'
    const hash = createHash('sha256')
      .update(await readFile(name))
      .digest('hex')
    if (!history.rows.some((row) => row.name === name && row.hash === hash)) throw Error('Legacy SQL mismatch: ' + name)
  }
  const facts = await legacyFacts()
  const spaces = await db.query('select id from spaces order by id')
  const plans = []
  for (const { id } of spaces.rows) {
    await db.query(`select set_config('app.workspace_id',$1,true)`, [id])
    plans.push(await inspectPlan(db, id, facts))
  }
  const orphans = await db.query(
    `select id from agent_profiles p where not exists(select from members where actor_id=p.id and type='agent') order by id`,
  )
  const blocked = orphans.rows.length > 0 || plans.some((plan) => plan.status === 'blocked')
  console.log(JSON.stringify({ blocked, orphanProfiles: orphans.rows.map((r) => r.id), plans }))
} finally {
  db.release(true)
  await pool.end()
}
