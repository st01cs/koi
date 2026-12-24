import { botJob } from './bots.ts'
import { PgBoss } from 'pg-boss'
import { env, pool, frozen } from '../api/config.ts'
import { tenant, transaction } from '../api/session.ts'
import { tick as automation, publish } from '../../modules/automation/index.ts'
import { tick as migration } from '../../modules/migration/index.ts'
import { tick as execution } from '../../modules/execution/index.ts'
import pino from 'pino'
const log = pino()
if (frozen) {
  log.info('Worker disabled during Bot upgrade preflight')
  process.exit(0)
}
const boss = new PgBoss({ connectionString: env('DATABASE_URL'), schema: 'pgboss', createSchema: false })
boss.on('error', (e) => log.error({ name: e.name }, 'job queue error'))
await boss.start()
const jobs = { automation, migration, execution, publish }
for (const [queue, run] of Object.entries(jobs)) {
  await boss.createQueue(queue, { retryLimit: 3, retryDelay: 3, deleteAfterSeconds: 300 })
  await boss.work<{ id: string }>(queue, { pollingIntervalSeconds: 1, batchSize: 64 }, async (jobs) => {
    for (const job of jobs) {
      try {
        let more = false
        const until = Date.now() + 1400
        do {
          more = false
          await transaction(async (db) => {
            const row = (await db.query('select system_id,bot_model from spaces where id=$1', [job.data.id])).rows[0]
            if (!row) return
            if (
              !(
                await db.query('select pg_try_advisory_xact_lock(hashtextextended($1, 21)) as locked', [
                  queue + job.data.id,
                ])
              ).rows[0].locked
            )
              return
            if (row.bot_model) await botJob(db, job.data.id, row.system_id, queue)
            else await run(await tenant(db, { id: row.system_id, name: 'System' }, job.data.id))
            if (queue === 'migration')
              more = !!(
                await db.query(
                  `select from jira_jobs where status in ('running','reading') and available_at<=now() limit 1`,
                )
              ).rowCount
          })
        } while (more && Date.now() < until)
      } catch (error) {
        const e = error as Error & { code?: string }
        log.error({ queue, job: job.id, code: e.code, trace: e.stack?.split('\n').slice(1, 4) }, 'job failed')
        await boss.fail(queue, job.id, { error: 'JOB_FAILED' })
      }
    }
  })
}
async function schedule() {
  const { rows } = await pool.query('select id from spaces')
  for (const { id } of rows)
    for (const q of Object.keys(jobs)) await boss.send(q, { id }, { singletonKey: id, singletonSeconds: 3 })
}
await schedule()
const timer = setInterval(() => schedule().catch(() => log.error('schedule failed')), 3000)
log.info('worker ready')
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, async () => {
    clearInterval(timer)
    await boss.stop()
    await pool.end()
  })
