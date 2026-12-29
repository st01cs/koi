import { randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { auditEvent, type Command, type Snapshot } from '../../packages/runner-contracts/index.ts'

export function audit(root: string) {
  const file = join(root, 'audit.sqlite')
  const fd = openSync(file, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600)
  try {
    const s = fstatSync(fd)
    if (!s.isFile() || s.uid !== process.getuid?.() || s.nlink !== 1 || s.mode & 0o077) throw Error('UNSAFE_AUDIT')
  } finally {
    closeSync(fd)
  }
  const db = new DatabaseSync(file)
  db.exec(
    `PRAGMA trusted_schema=OFF; CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY,at TEXT NOT NULL,action TEXT NOT NULL,source TEXT NOT NULL,outcome TEXT NOT NULL) STRICT`,
  )
  // There is no resolution marker. Never infer closure from the age of a security or work event.
  const routine = `outcome='ok' AND ((action='started' AND source='service') OR action='tools')`
  db.exec(`CREATE INDEX IF NOT EXISTS routine_events_at ON events(at) WHERE ${routine}`)
  const rotate = db.prepare(`DELETE FROM events WHERE rowid IN (
    SELECT rowid FROM events WHERE ${routine} AND at < ? ORDER BY at LIMIT 256
  )`)
  const day = 86_400_000
  let nextRotation = 0
  const insert = db.prepare('INSERT INTO events VALUES(?,?,?,?,?)')
  function write(action: string, source: string, outcome: string) {
    const event = auditEvent.parse({ id: randomUUID(), at: new Date().toISOString(), action, source, outcome })
    const now = Date.parse(event.at)
    if (now >= nextRotation) {
      const { changes } = rotate.run(new Date(now - 180 * day).toISOString())
      nextRotation = changes === 256 ? now : now + day
    }
    insert.run(event.id, event.at, event.action, event.source, event.outcome)
  }
  write('started', 'service', 'ok')
  const read = () =>
    db
      .prepare('SELECT * FROM events ORDER BY rowid DESC LIMIT 100')
      .all()
      .reverse()
      .map((e) => auditEvent.parse(e))
  type Handler = (method: Command, input: unknown, peer: 'gui' | 'cli' | 'denied') => Promise<Snapshot>
  return {
    close: () => db.close(),
    wrap:
      (handle: Handler): Handler =>
      async (method, input, peer) => {
        if (method === 'logs') return { ...(await handle(method, input, peer)), events: read() }
        if (['status', 'navigate', 'doctor'].includes(method)) return handle(method, input, peer)
        const op = typeof input === 'object' && input && 'action' in input ? input.action : null
        if (
          typeof op === 'string' &&
          ['status', 'list', 'connections'].includes(op) &&
          ['workspace', 'pair', 'runtime', 'resources', 'lifecycle', 'distribution'].includes(method)
        )
          return handle(method, input, peer)
        const personal =
          method === 'pair' && op === 'personal' && input && typeof input === 'object' && 'change' in input
            ? input.change
            : undefined
        if (method === 'pair' && op === 'personal' && !personal) return handle(method, input, peer)
        const action = auditEvent.shape.action.safeParse(
          personal && typeof personal === 'object' && 'type' in personal
            ? personal.type === 'revoke'
              ? 'revoke'
              : 'approve'
            : op === 'approveBackground'
              ? 'approve'
              : op,
        )
        const label =
          action.success &&
          !['started', 'pause', 'resume', 'emergency-stop'].includes(action.data) &&
          ['runtime', 'pair', 'resources', 'lifecycle', 'workspace'].includes(method)
            ? action.data
            : method
        try {
          const result = await handle(method, input, peer)
          const denied =
            ['pair', 'runtime'].includes(method) &&
            result.data &&
            typeof result.data === 'object' &&
            'problem' in result.data &&
            result.data.problem
          write(label, peer, denied ? 'failed' : 'ok')
          return result
        } catch (error) {
          write(label, peer, 'failed')
          throw error
        }
      },
  }
}
