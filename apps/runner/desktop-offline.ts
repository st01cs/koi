import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { offlineReport } from '../../packages/runner-contracts/index.ts'

// Deliberately do not openStore: recovery must not initialize, migrate or claim runs.
export function offlineDoctor(root: string) {
  function inspect(name: string, sql: string) {
    try {
      const file = join(root, name)
      const dir = lstatSync(root),
        stat = lstatSync(file)
      if (
        !dir.isDirectory() ||
        !stat.isFile() ||
        stat.nlink !== 1 ||
        [dir, stat].some((s) => s.uid !== process.getuid?.() || s.mode & 0o077)
      )
        return null
      const db = new DatabaseSync(file, { readOnly: true })
      try {
        db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON')
        if (db.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok') return null
        return db.prepare(sql).get() ?? null
      } finally {
        db.close()
      }
    } catch {
      return null
    }
  }
  return offlineReport.parse({
    live: 'unknown',
    platform: process.platform,
    architecture: process.arch,
    index: inspect(
      'desktop.sqlite',
      `SELECT (SELECT count(*) FROM connections) AS connections,count(*) AS runs,
   count(*) FILTER(WHERE state IN ('unknown','active')) AS unverified,
   count(*) FILTER(WHERE delivery IS NOT NULL) AS deliveries FROM runs`,
    ),
    audit: inspect(
      'audit.sqlite',
      `SELECT count(*) AS events,count(*) FILTER(WHERE outcome='failed') AS failures FROM events`,
    ),
  })
}
