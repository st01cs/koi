import { randomUUID } from 'node:crypto'
import { closeSync, constants, copyFileSync, lstatSync, mkdirSync, openSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import type { LocalPolicyState } from './local-policy.ts'

const connection = z.strictObject({
  baseUrl: z
    .url()
    .transform((value) => new URL(value))
    .refine(
      (u) =>
        !u.username &&
        !u.password &&
        !u.href.includes('?') &&
        !u.href.includes('#') &&
        (u.protocol === 'https:' ||
          (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))),
    )
    .transform((u) => u.href.replace(/\/$/, '')),
  workspace: z.uuid(),
  deviceId: z.uuid(),
  alias: z.string().trim().min(1).max(128),
  purpose: z.enum(['personal', 'shared']),
  ownerId: z.uuid(),
  secretRef: z
    .string()
    .regex(/^keychain:[a-f0-9-]{36}$/)
    .refine((v) => z.uuid().safeParse(v.slice(9)).success),
})
export type DesktopConnection = z.infer<typeof connection>
export function newSecretRef() {
  return `keychain:${randomUUID()}`
}

const migrations = [
  `CREATE TABLE settings (id INTEGER PRIMARY KEY CHECK(id=1), paused INTEGER NOT NULL CHECK(paused IN (0,1))) STRICT;
   INSERT INTO settings VALUES (1,0);
   CREATE TABLE connections (
     baseUrl TEXT NOT NULL, workspace TEXT NOT NULL, deviceId TEXT NOT NULL,
     alias TEXT NOT NULL, purpose TEXT NOT NULL, ownerId TEXT NOT NULL, secretRef TEXT NOT NULL UNIQUE,
     PRIMARY KEY(baseUrl, workspace)
   ) STRICT;`,
  `CREATE TABLE revoked (secretRef TEXT PRIMARY KEY) STRICT;
   CREATE TRIGGER disconnect AFTER DELETE ON connections BEGIN
     INSERT INTO revoked VALUES (OLD.secretRef);
   END;
   CREATE TRIGGER rotate AFTER UPDATE OF secretRef ON connections WHEN NEW.secretRef != OLD.secretRef BEGIN
     INSERT INTO revoked VALUES (OLD.secretRef);
   END;`,
  `ALTER TABLE settings ADD COLUMN policy TEXT;
   CREATE TABLE runs (id TEXT PRIMARY KEY, started INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('active','unknown','completed','failed','cancelled'))) STRICT;`,
  `ALTER TABLE runs ADD COLUMN backgroundAccount TEXT; CREATE INDEX usage ON runs(backgroundAccount,started);`,
  `CREATE TABLE pausedConnections(baseUrl TEXT NOT NULL,workspace TEXT NOT NULL,PRIMARY KEY(baseUrl,workspace),FOREIGN KEY(baseUrl,workspace) REFERENCES connections(baseUrl,workspace) ON DELETE CASCADE) STRICT;`,
  `ALTER TABLE runs ADD COLUMN destination TEXT; ALTER TABLE runs ADD COLUMN delivery BLOB;
   CREATE UNIQUE INDEX waiting ON runs(destination) WHERE delivery IS NOT NULL;`,
  `CREATE TABLE engineAccounts(id TEXT PRIMARY KEY, metadata TEXT NOT NULL) STRICT;`,
  `ALTER TABLE runs ADD COLUMN processGroup INTEGER CHECK(processGroup=0 OR processGroup>1);`,
  `ALTER TABLE runs ADD COLUMN receipt TEXT CHECK(receipt IN ('passed','failed','expired','detached','discarded'));
   UPDATE runs SET receipt='detached' WHERE destination IN (SELECT secretRef FROM revoked) AND delivery IS NOT NULL;
   CREATE TRIGGER protectDelivery AFTER INSERT ON revoked BEGIN
     UPDATE runs SET receipt='detached' WHERE destination=NEW.secretRef AND delivery IS NOT NULL;
   END;
   CREATE TRIGGER lateDelivery AFTER UPDATE OF delivery ON runs WHEN NEW.delivery IS NOT NULL AND NEW.destination IN (SELECT secretRef FROM revoked) BEGIN
     UPDATE runs SET receipt='detached' WHERE id=NEW.id;
   END;`,
  `CREATE TABLE trustedRoots(origin TEXT PRIMARY KEY, pem TEXT NOT NULL) STRICT;`,
]

function migrate(db: DatabaseSync, file: string) {
  db.exec('PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE')
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version)
  if (!Number.isInteger(version) || version < 0 || version > migrations.length) throw Error('UNSUPPORTED_STORE_VERSION')
  if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') throw Error('STORE_CORRUPT')
  if (!version && db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) throw Error('UNKNOWN_STORE')
  if (version && version < migrations.length) {
    // The writer lock excludes changes during the copy. Never copy a database with a separate WAL.
    if (db.prepare('PRAGMA journal_mode').get()?.journal_mode !== 'delete') throw Error('UNSAFE_STORE_BACKUP')
    const backup = `${file}.v${version}.bak`
    const temp = `${backup}.${randomUUID()}`
    copyFileSync(file, temp, constants.COPYFILE_EXCL)
    renameSync(temp, backup)
  }
  for (let i = version; i < migrations.length; i++) db.exec(`${migrations[i]} PRAGMA user_version=${i + 1};`)
  if (!db.prepare('SELECT policy, paused FROM settings WHERE id=1 AND paused IN (0,1)').get())
    throw Error('STORE_CORRUPT')
  db.prepare('SELECT baseUrl, workspace, deviceId, alias, purpose, ownerId, secretRef FROM connections LIMIT 0').all()
  db.prepare('SELECT secretRef FROM revoked LIMIT 0').all()
  db.exec('COMMIT')
}

function checkPrivate(path: string, directory: boolean) {
  const s = lstatSync(path)
  if ((directory ? !s.isDirectory() : !s.isFile() || s.nlink !== 1) || s.uid !== process.getuid?.() || s.mode & 0o077)
    throw Error('UNSAFE_PERMISSIONS')
}

export function openStore(root: string) {
  mkdirSync(root, { recursive: true, mode: 0o700 })
  checkPrivate(root, true)
  const file = join(root, 'desktop.sqlite')
  closeSync(openSync(file, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600))
  checkPrivate(file, false)
  const db = new DatabaseSync(file)
  try {
    migrate(db, file)
  } catch (error) {
    db.close()
    throw error
  }
  return {
    close() {
      if (db.isOpen) db.close()
    },
    policy: {
      load() {
        const value = db.prepare('SELECT policy FROM settings WHERE id=1').get()?.policy
        return value === null ? null : JSON.parse(String(value))
      },
      save(state: LocalPolicyState): undefined {
        db.prepare('UPDATE settings SET policy=?, paused=? WHERE id=1').run(
          JSON.stringify(state),
          Number(state.mode !== 'ready'),
        )
      },
    },
    usage(account: string) {
      return Number(
        db
          .prepare('SELECT count(*) AS n FROM runs WHERE backgroundAccount=? AND started>=?')
          .get(account, new Date().setHours(0, 0, 0, 0))?.n,
      )
    },
    beginRun(id: string, background?: { account: string; limit: number }) {
      const key = z.uuid().parse(id)
      if (db.prepare('SELECT 1 FROM runs WHERE id=?').get(key)) return false
      if (db.prepare("SELECT 1 FROM runs WHERE state='active' OR (state='unknown' AND processGroup IS NOT 0)").get())
        throw Error('BUSY')
      const account = background ? z.uuid().parse(background.account) : null
      const now = Date.now()
      if (background) {
        const day = new Date(now).setHours(0, 0, 0, 0)
        const count = Number(
          db.prepare('SELECT count(*) AS n FROM runs WHERE backgroundAccount=? AND started>=?').get(account, day)?.n,
        )
        if (count >= z.int().nonnegative().parse(background.limit)) throw Error('DAILY_LIMIT')
      }
      db.prepare("INSERT INTO runs(id,started,state,backgroundAccount) VALUES (?,?,'active',?)").run(key, now, account)
      return true
    },
    finishRun(
      id: string,
      state: 'completed' | 'failed' | 'cancelled',
      delivery?: { destination: string; body: Uint8Array },
    ) {
      if (
        !db
          .prepare("UPDATE runs SET state=?, destination=?, delivery=? WHERE id=? AND state='active'")
          .run(state, delivery?.destination ?? null, delivery?.body ?? null, id).changes
      )
        throw Error('STALE_RUN')
    },
    accounts(): unknown[] {
      return db
        .prepare('SELECT metadata FROM engineAccounts')
        .all()
        .map((row) => JSON.parse(String(row.metadata)))
    },
    addAccount(id: string, metadata: object) {
      db.prepare('INSERT INTO engineAccounts VALUES(?,?)').run(id, JSON.stringify(metadata))
    },
    deleteAccount(id: string) {
      db.prepare('DELETE FROM engineAccounts WHERE id=?').run(id)
    },
    waiting(destination: string) {
      const row = db
        .prepare('SELECT id,delivery,receipt FROM runs WHERE destination=? AND delivery IS NOT NULL')
        .get(destination)
      if (!row) return
      if (!(row.delivery instanceof Uint8Array)) throw Error('INVALID_DELIVERY')
      return { id: String(row.id), body: row.delivery, held: row.receipt != null }
    },
    pendingResults() {
      return Number(db.prepare('SELECT COUNT(*) AS n FROM runs WHERE delivery IS NOT NULL').get()?.n)
    },
    settle(destination: string, id: string, status: 'passed' | 'failed' | 'expired') {
      db.prepare(`UPDATE runs SET receipt=?1,delivery=CASE WHEN ?1='passed' THEN NULL ELSE delivery END,
        destination=CASE WHEN ?1='passed' THEN NULL ELSE destination END
        WHERE id=?2 AND destination=?3 AND receipt IS NULL AND delivery IS NOT NULL`).run({
        '?1': status,
        '?2': id,
        '?3': destination,
      })
    },
    discardHeld(id: string, receipt: string) {
      if (
        !db
          .prepare(
            `UPDATE runs SET delivery=NULL,destination=NULL,receipt='discarded' WHERE id=? AND receipt=? AND receipt IN ('failed','expired','detached') AND delivery IS NOT NULL`,
          )
          .run(id, receipt).changes
      )
        throw Error('STALE_RESULT')
    },
    trackGroup(id: string, pid: number) {
      if (
        !db
          .prepare("UPDATE runs SET processGroup=? WHERE id=? AND state='active' AND processGroup IS NULL")
          .run(z.int().min(2).parse(pid), id).changes
      )
        throw Error('STALE_RUN')
    },
    inspectGroups() {
      // A stale PID may now belong to someone else. Probe only, never signal it.
      for (const row of db.prepare("SELECT id,processGroup FROM runs WHERE state='unknown' AND processGroup>1").all()) {
        try {
          process.kill(-Number(row.processGroup), 0)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ESRCH')
            db.prepare("UPDATE runs SET processGroup=0 WHERE id=? AND state='unknown' AND processGroup=?").run(
              row.id!,
              row.processGroup!,
            )
        }
      }
    },
    recoverRuns() {
      db.exec("UPDATE runs SET state='unknown' WHERE state='active'")
    },
    history() {
      return db
        .prepare(
          "SELECT id,started,COALESCE(receipt,CASE WHEN delivery IS NOT NULL THEN 'waiting' END) AS receipt,CASE WHEN state='unknown' AND processGroup=0 THEN 'interrupted' ELSE state END AS state FROM runs ORDER BY (state='active' OR (state='unknown' AND processGroup IS NOT 0)) DESC, (delivery IS NOT NULL) DESC,started DESC,rowid DESC LIMIT 100",
        )
        .all()
    },
    rootCA(origin: string) {
      return db.prepare('SELECT pem FROM trustedRoots WHERE origin=?').get(origin)?.pem as string | undefined
    },
    setRootCA(origin: string, pem: string | null) {
      if (pem === null) db.prepare('DELETE FROM trustedRoots WHERE origin=?').run(origin)
      else db.prepare('INSERT OR REPLACE INTO trustedRoots VALUES (?,?)').run(origin, pem)
    },
    paused() {
      return db.prepare('SELECT paused FROM settings WHERE id=1').get()?.paused === 1
    },
    setPaused(value: boolean) {
      db.prepare('UPDATE settings SET paused=? WHERE id=1 AND policy IS NULL').run(Number(value))
    },
    connectionPaused(c: DesktopConnection) {
      return !!db.prepare('SELECT 1 FROM pausedConnections WHERE baseUrl=? AND workspace=?').get(c.baseUrl, c.workspace)
    },
    pauseConnection(c: DesktopConnection, paused: boolean) {
      db.prepare(
        paused
          ? 'INSERT OR IGNORE INTO pausedConnections VALUES (?,?)'
          : 'DELETE FROM pausedConnections WHERE baseUrl=? AND workspace=?',
      ).run(c.baseUrl, c.workspace)
    },
    connections(): DesktopConnection[] {
      return db
        .prepare('SELECT * FROM connections ORDER BY baseUrl, workspace')
        .all()
        .map((row) => connection.parse(row))
    },
    saveConnection(input: DesktopConnection) {
      const c = connection.safeParse(input)
      if (!c.success) throw Error('INVALID_CONNECTION')
      const { baseUrl, workspace, deviceId, alias, purpose, ownerId, secretRef } = c.data
      const result = db
        .prepare(`INSERT INTO connections SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM revoked WHERE secretRef=?)
        ON CONFLICT(baseUrl, workspace) DO UPDATE SET alias=excluded.alias, purpose=excluded.purpose
        WHERE deviceId=excluded.deviceId AND ownerId=excluded.ownerId AND secretRef=excluded.secretRef`)
        .run(baseUrl, workspace, deviceId, alias, purpose, ownerId, secretRef, secretRef)
      if (!result.changes) throw Error('STALE_CONNECTION')
    },
    rotateSecret(previous: string, next: string) {
      if (!connection.shape.secretRef.safeParse(next).success) throw Error('INVALID_CONNECTION')
      const result = db
        .prepare(`UPDATE connections SET secretRef=? WHERE secretRef=?
        AND NOT EXISTS (SELECT 1 FROM revoked WHERE secretRef=?)`)
        .run(next, previous, next)
      if (!result.changes) throw Error('STALE_CONNECTION')
    },
    removeConnection(secretRef: string) {
      db.prepare('DELETE FROM connections WHERE secretRef=?').run(secretRef)
    },
  }
}
export type DesktopStore = ReturnType<typeof openStore>
