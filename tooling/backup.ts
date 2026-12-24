import { reconcileErasures } from './bot-erasure.ts'
import { execFileSync } from 'node:child_process'
import { cp, mkdir, access, writeFile, readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Pool } from 'pg'
import { env } from '../apps/api/config.ts'
const [mode, dir] = process.argv.slice(2)
if (!dir || !['backup', 'restore'].includes(mode ?? ''))
  throw Error('Usage: pnpm backup -- <new-directory> or pnpm restore -- <backup-directory>')
if (process.env.S3_BUCKET) throw Error('Use an independently versioned S3 snapshot before proceeding')
const restoring = mode === 'restore',
  source = env('ADMIN_DATABASE_URL'),
  target = restoring ? env('RESTORE_DATABASE_URL') : source
const url = new URL(target),
  path = resolve(dir),
  archive = join(path, 'db.dump'),
  objects = join(path, 'objects'),
  manifest = join(path, 'manifest.json')
const pg = (name: string, ...args: string[]) =>
  execFileSync(process.env.PGTOOLS ? join(process.env.PGTOOLS, name) : name, args, {
    env: {
      ...process.env,
      PGHOST: url.hostname,
      PGPORT: url.port || '5432',
      PGUSER: decodeURIComponent(url.username),
      PGPASSWORD: decodeURIComponent(url.password),
      PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
      PGSSLMODE: url.searchParams.get('sslmode') ?? 'prefer',
    },
    stdio: 'inherit',
  })
const pool = new Pool({ connectionString: target })
const files = resolve(restoring ? env('RESTORE_FILE_ROOT') : (process.env.FILE_ROOT ?? '.local/files'))
async function verify(root: string) {
  const { rows } = await pool.query('select workspace_id,object_id from files')
  for (const r of rows) await access(join(root, r.workspace_id, r.object_id))
  return rows.length
}
try {
  if (!restoring) {
    await mkdir(path, { mode: 0o700 })
    pg('pg_dump', '--format=custom', '--file', archive)
    if (existsSync(files)) await cp(files, objects, { recursive: true })
    else await mkdir(objects)
    const count = await verify(objects)
    await writeFile(manifest, JSON.stringify({ objects: count, format: 1 }))
    console.log('backup verified', count, 'files')
  } else {
    if (source === target || existsSync(files))
      throw Error('Restore requires an empty database and a new file location')
    const info = JSON.parse(await readFile(manifest, 'utf8'))
    if (info.format !== 1) throw Error('invalid manifest')
    if (
      (await pool.query(`select from pg_tables where schemaname not in ('pg_catalog','information_schema')`)).rowCount
    )
      throw Error('Database is not empty')
    if (!(await pool.query(`select from pg_roles where rolname='app' and not rolbypassrls and not rolsuper`)).rowCount)
      throw Error('Provision runtime role app first')
    pg(
      'pg_restore',
      '--exit-on-error',
      '--single-transaction',
      '--dbname',
      decodeURIComponent(url.pathname.slice(1)),
      archive,
    )
    await reconcileErasures(source, pool)
    await cp(objects, files, { recursive: true })
    const count = await verify(files)
    if (count !== info.objects) throw Error('Attachment count mismatch')
    console.log('restore verified', count, 'files')
  }
} finally {
  await pool.end()
}
