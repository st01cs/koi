import { withDocument } from '../../apps/api/core.ts'
import { Fault, saveFile, type Context } from '../../apps/api/core.ts'
import { attachment, type Reader } from './jira.ts'
import {
  attributionConflict,
  digest,
  ImportError,
  object,
  str,
  type Options,
  type Source,
  type Ticket,
  type Related,
  type Attachment,
} from './model.ts'

export type Job = {
  id: string
  actor_id: string
  project_id: string
  origin: string
  source: Source
  mode: 'csv' | 'api'
  cursor: string | null
  credential: string | null
  options: Options & { projectKey: string }
  attempts: number
  status: 'reading' | 'preview' | 'running' | 'paused' | 'completed' | 'failed'
  phase: 'read' | 'write' | 'link' | 'done'
}
type Row = {
  ordinal: number
  ticket: Ticket
  fingerprint: string
  issue_id: string | null
  status: string
  error: string | null
}
class Conflict extends ImportError {}
async function record(
  c: Context,
  j: Job,
  issueId: string | null,
  item: Related | (Attachment & { kind: 'attachment' }),
  read?: Reader,
) {
  const { db } = c
  const ref = [j.project_id, j.origin, issueId ?? '', item.kind, item.id]
  const existing = (
    await db.query(
      `select m.*,r.id,r.updated_at=m.modified unchanged from jira_records m left join records r on m.record_id=r.id
    where m.project_id=$1 and m.origin=$2 and scope=$3 and m.kind=$4 and source_id=$5 for update of m`,
      ref,
    )
  ).rows[0]
  const fingerprint = digest(item)
  if (existing) {
    if (!existing.id) throw new Conflict(`${item.kind} ${item.id}: deleted locally`)
    if (fingerprint === existing.fingerprint) return String(existing.id)
    if (!existing.unchanged || item.kind === 'attachment') throw new Conflict(`${item.kind} ${item.id}: modified`)
  }
  let id: string
  if (item.kind === 'attachment') {
    if (!read || !issueId) throw new ImportError('Missing attachment reader')
    const buffer = await attachment(read, j.source, item)
    id = (await saveFile(c, issueId, item.name, buffer, item.mime)).id
    await db.query(`update records set data=data||$2::jsonb where id=$1`, [
      id,
      { jiraId: item.id, author: item.author, created: item.created },
    ])
  } else {
    const data = { ...item.data, jiraId: item.id }
    if (existing) {
      const changed = await db.query(
        `update records set data=$2,updated_at=clock_timestamp() where id=$1 and updated_at=(select modified from jira_records where record_id=$1)`,
        [existing.id, withDocument(item.kind, data)],
      )
      if (!changed.rowCount) throw new Conflict(`${item.kind}: changed locally`)
      id = existing.id
    } else id = (await c.record(item.kind, data, issueId, j.project_id)).id
  }
  const author = item.kind === 'attachment' ? item.author : object(item.data.author)
  const created = item.kind === 'attachment' ? item.created : str(item.data.created)
  const time = created && Number.isFinite(Date.parse(created)) ? new Date(created) : null
  await db.query(`update records set created_at=coalesce($2,created_at),actor_id=coalesce($3,actor_id) where id=$1`, [
    id,
    time,
    author?.actorId ?? null,
  ])
  await db.query(
    `insert into jira_records(project_id,origin,scope,kind,source_id,record_id,fingerprint,modified)
    select $1,$2,$3,$4,$5,id,$7,updated_at from records where id=$6
    on conflict(workspace_id,project_id,origin,scope,kind,source_id) do update set fingerprint=excluded.fingerprint,modified=excluded.modified`,
    [...ref, id, fingerprint],
  )
  return id
}
async function mappingFor(c: Context, j: Job, r: Row) {
  const { db } = c
  const map = (
    await db.query(`select * from jira_sources where project_id=$1 and origin=$2 and key=$3 for update`, [
      j.project_id,
      j.origin,
      r.ticket.key,
    ])
  ).rows[0]
  if (!map) return null
  if (!(await db.query(`select from issues where id=$1 for update`, [map.issue_id])).rowCount)
    throw new Conflict('Deleted locally')
  const old = await c.issue(map.issue_id)
  if (
    old.version !== map.version ||
    (map.source_updated && r.ticket.updated && Date.parse(r.ticket.updated) < +map.source_updated)
  )
    throw new Conflict('Target edited or source older')
  if ((await db.query(`select from runs where issue_id=$1 and status in ('running','suspended')`, [old.id])).rowCount)
    throw new Conflict('Active execution')
  return { old, map }
}
async function write(c: Context, j: Job, r: Row, read?: Reader) {
  const { db } = c,
    t = r.ticket
  const current = await mappingFor(c, j, r)
  const old = current?.old
  if (current?.map.fingerprint === r.fingerprint && old) {
    await db.query(`update jira_rows set status='skipped',issue_id=$3,target_key=$4 where job_id=$1 and ordinal=$2`, [
      j.id,
      r.ordinal,
      old.id,
      old.key,
    ])
    return
  }
  if (current && (r.status === 'create' || r.status === 'skip') && current.map.job_id !== j.id)
    throw new Conflict('Source mapping changed since preview')
  if (c.workspace.botModel === true && current && current.map.job_id !== j.id) {
    const previous = await db.query<{ ticket: Ticket }>(
      `select ticket from jira_rows where job_id=$1 and key=$2 and issue_id=$3`,
      [current.map.job_id, t.key, current.old.id],
    )
    if (previous.rows.some(({ ticket }) => attributionConflict(ticket, t)))
      throw new Conflict('Jira identity differs from confirmed attribution')
  }
  let sprintId: string | null = null
  const planning = []
  for (const item of t.records)
    if (item.kind === 'sprint' || item.kind === 'release') {
      const id = await record(c, j, null, item)
      planning.push({ kind: item.kind, id })
      if (item.kind === 'sprint' && item.data.status !== 'closed') sprintId = id
    }
  const jira = {
    ...t.extra,
    key: t.key,
    id: t.id,
    url: t.url,
    source: j.source,
    reporter: t.reporter,
    assignee: t.assignee,
    created: t.created,
    updated: t.updated,
    planning,
    automation: false,
  }
  const input = {
    projectId: j.project_id,
    title: t.title,
    description: t.description,
    priority: t.priority,
    status: t.status,
    type: t.type,
    labels: t.labels,
    assigneeId: t.assignee?.draft ? null : (t.assignee?.actorId ?? null),
    sprintId,
    fields: { ...old?.fields, ...object(t.extra.custom), jira },
  }
  const issue = old ? await c.update(old.id, { ...input, version: old.version }) : await c.create(input)
  if (!old && issue.key !== t.key) {
    const number = Number(t.key.split('-')[1])
    if (
      t.key.split('-')[0] === issue.key.split('-')[0] &&
      number > 0 &&
      number < 2_000_000_000 &&
      !(await db.query('select from issues where key=$1', [t.key])).rowCount
    ) {
      await db.query('update projects set counter=greatest(counter,$2) where id=$1', [j.project_id, number])
      await db.query('update issues set key=$2 where id=$1', [issue.id, t.key])
      issue.key = t.key
    }
  }
  for (const item of t.records)
    if (item.kind !== 'sprint' && item.kind !== 'release') await record(c, j, issue.id, item)
  const failures: string[] = []
  for (const file of t.files) {
    try {
      await record(c, j, issue.id, { ...file, kind: 'attachment' }, read)
    } catch (e) {
      if (!(e instanceof ImportError) || e instanceof Conflict || (e.retryAfter && j.attempts < 4)) throw e
      failures.push(`attachment ${file.id} ${file.name}: ${e.message}`)
    }
  }
  await db.query(
    `update issues set created_at=coalesce($2,created_at),updated_at=coalesce($3,updated_at) where id=$1`,
    [issue.id, t.created, t.updated],
  )
  await db.query(
    `insert into jira_sources(project_id,origin,key,source_id,url,issue_id,fingerprint,version,source_updated,job_id)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict(workspace_id,project_id,origin,key) do update set
    fingerprint=excluded.fingerprint,version=excluded.version,source_updated=excluded.source_updated,url=excluded.url,source_id=excluded.source_id,job_id=excluded.job_id`,
    [
      j.project_id,
      j.origin,
      t.key,
      t.id,
      t.url,
      issue.id,
      failures.length ? '' : r.fingerprint,
      issue.version,
      t.updated,
      j.id,
    ],
  )
  await db.query(`update jira_rows set status=$3,issue_id=$4,target_key=$5,error=$6 where job_id=$1 and ordinal=$2`, [
    j.id,
    r.ordinal,
    failures.length ? 'failed' : old ? 'updated' : 'created',
    issue.id,
    issue.key,
    failures.join('; ') || null,
  ])
}
async function link(c: Context, j: Job, r: Row) {
  const { db } = c,
    t = r.ticket
  const refs = t.blockedBy
  const wanted = [...new Set([...refs, t.parent].filter(Boolean))]
  const found = await db.query(
    `select s.key,s.source_id,s.issue_id from jira_sources s join issues i on s.issue_id=i.id where s.project_id=$1 and s.origin=$2 and (s.key=any($3) or s.source_id=any($3))`,
    [j.project_id, j.origin, wanted],
  )
  const ids = new Map<string, string>()
  for (const row of found.rows) {
    ids.set(row.key, row.issue_id)
    if (row.source_id) ids.set(row.source_id, row.issue_id)
  }
  const missing = wanted.filter((ref) => !ids.has(ref))
  const current = await mappingFor(c, j, r)
  if (!current) throw new Conflict('Missing source mapping')
  const { old } = current
  const parentId = ids.get(t.parent) ?? null,
    blockedBy = [...new Set(refs.flatMap((ref) => ids.get(ref) ?? []))].sort()
  if (missing.length) throw new ImportError(`Unresolved references: ${missing.join(', ')}`)
  if (old.parentId !== parentId || JSON.stringify([...old.blockedBy].sort()) !== JSON.stringify(blockedBy)) {
    const changed = await c.update(old.id, { version: old.version, parentId, blockedBy })
    await db.query('update jira_sources set version=$2 where issue_id=$1', [old.id, changed.version])
    await db.query('update issues set updated_at=coalesce($2,updated_at) where id=$1', [old.id, t.updated])
  }
  await db.query('update jira_rows set linked=true where job_id=$1 and ordinal=$2', [j.id, r.ordinal])
}
export async function batch(c: Context, j: Job, read?: Reader) {
  const { db } = c
  await db.query(`select pg_advisory_xact_lock(hashtextextended($1,0))`, [c.workspace.id])
  const writing = j.phase === 'write'
  const query = writing
    ? `status in ('create','update','skip')`
    : `issue_id is not null and not linked and status in ('skipped','updated','created','failed')`
  const { rows } = await db.query<Row>(
    `select * from jira_rows where job_id=$1 and ${query} order by ordinal limit 100`,
    [j.id],
  )
  for (const row of rows) {
    await db.query('savepoint jira_row')
    try {
      if (writing) await write(c, j, row, read)
      else await link(c, j, row)
    } catch (e) {
      await db.query('rollback to savepoint jira_row')
      if (e instanceof ImportError && e.retryAfter && j.attempts < 4) throw e
      const message =
        e instanceof ImportError ? e.message : e instanceof Fault ? e.code : 'Record validation or storage failed'
      await db.query(
        `update jira_rows set status=$3,error=concat_ws('; ',error,$4::text),linked=true where job_id=$1 and ordinal=$2`,
        [j.id, row.ordinal, e instanceof Conflict ? 'conflict' : 'failed', message],
      )
    } finally {
      await db.query('release savepoint jira_row')
    }
  }
  if (rows.length === 100) return false
  if (writing) {
    await db.query(
      `update jira_rows set linked=true where job_id=$1 and status='created' and ticket->>'parent'='' and ticket->'blockedBy'='[]'::jsonb`,
      [j.id],
    )
    await db.query(`update jira_jobs set phase='link' where id=$1`, [j.id])
    return false
  }
  await db.query(`update jira_jobs set phase='done',status='completed',credential=null where id=$1`, [j.id])
  return true
}
