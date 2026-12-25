import { type Context, fail } from '../../apps/api/core.ts'
import type { ContentDocument } from '../../packages/contracts/visual.ts'

import { parseContent, projectContent } from './validation.ts'

function submission(document: ContentDocument) {
  if (process.env.KOI_VISUAL_SUBMIT === '0') fail(403, 'VISUAL_SUBMIT_DISABLED')
  return parseContent(document)
}

type Transaction = Pick<Context, 'db'>
export type ContentOwner = { recordId: string } | { roomId: string; messageId: string }

function keys(owner: ContentOwner) {
  return 'recordId' in owner ? [owner.recordId, null, null] : [null, owner.roomId, owner.messageId]
}
const matchOwner = `record_id is not distinct from $1::uuid and room_id is not distinct from $2::uuid
  and message_id is not distinct from $3::uuid`

// The caller writes the owner and event in this transaction. Lock the owner before allocating a revision.
export async function saveContent(
  { db }: Transaction,
  owner: ContentOwner,
  document: ContentDocument,
  ownerVersion = 1,
): Promise<number> {
  const validated = submission(document)
  const { sections, ...shared } = validated
  if (sections) {
    const projects = Array.from(new Set(sections.map((s) => s.projectId)))
    const allowed = await db.query('select id from projects where id=any($1::uuid[]) for share', [projects])
    if (allowed.rowCount !== projects.length) fail(403, 'CONTENT_SCOPE_DENIED')
  }
  const {
    rows: [row],
  } =
    'recordId' in owner
      ? await db.query(
          `select content_version as version,actor_id=principal() as author from records where id=$1 and kind in ('comment','submission') for update`,
          [owner.recordId],
        )
      : await db.query(
          `select version,actor_id=principal() as author from chat_messages where room_id=$1 and id=$2 and state='complete' for update`,
          [owner.roomId, owner.messageId],
        )
  if (!row) fail(404, 'CONTENT_OWNER_NOT_FOUND')
  if (!row.author) fail(403, 'CONTENT_AUTHOR_REQUIRED')
  if (row.version !== ownerVersion) fail(409, 'VERSION_CONFLICT')
  const {
    rows: [last],
  } = await db.query(
    `select revision,owner_version,visible_content(c)=$4::jsonb as identical from content_revisions c where ${matchOwner} order by revision desc limit 1`,
    [...keys(owner), validated],
  )
  if (last?.owner_version === ownerVersion) {
    if (!last.identical) fail(409, 'VERSION_CONFLICT')
    return last.revision
  }
  const revision = (last?.revision ?? 0) + 1
  const saved = await db.query(
    `insert into content_revisions(record_id,room_id,message_id,revision,owner_version,document) values($1,$2,$3,$4,$5,$6) returning revision_id`,
    [...keys(owner), revision, ownerVersion, shared],
  )
  if (sections)
    await db.query(
      `insert into content_sections(revision_id,ordinal,project_id,document)
    select $1,ord,(part->>'projectId')::uuid,part->'content' from jsonb_array_elements($2::jsonb) with ordinality as x(part,ord)`,
      [saved.rows[0].revision_id, JSON.stringify(sections)],
    )
  return revision
}

type Deferred = { deferred: true }
export function readPreviews(c: Transaction, owners: ContentOwner[]) {
  return readContents(c, owners, true)
}
export function readContents(c: Transaction, owners: ContentOwner[]): Promise<Map<string, ContentDocument>>
export function readContents(
  c: Transaction,
  owners: ContentOwner[],
  preview: true,
): Promise<Map<string, ContentDocument | Deferred>>
export async function readContents({ db }: Transaction, owners: ContentOwner[], preview = false) {
  if (!owners.length) return new Map()
  const { rows } = await db.query<{ id: string; document: ContentDocument | null }>(
    `
    with wanted as (select * from jsonb_to_recordset($1) as w("recordId" uuid,"roomId" uuid,"messageId" uuid))
     ,visible as materialized (
    select r.id,visible_content(c) as document from wanted w join records r on r.id=w."recordId"
      join content_revisions c on c.record_id=r.id and c.owner_version=r.content_version
    union all
    select m.id,c.document from wanted w join chat_messages m on m.room_id=w."roomId" and m.id=w."messageId"
      join lateral (select visible_content(cr) as document from content_revisions cr where room_id=m.room_id and message_id=m.id
        and owner_version>=m.content_since order by revision desc limit 1) c on true) select id,case when $2 and octet_length(document::text)>65536 then null else document end as document from visible`,
    [JSON.stringify(owners), preview],
  )
  const result = new Map<string, ContentDocument | Deferred>()
  for (const row of rows) result.set(row.id, row.document ? projectContent(row.document) : { deferred: true })
  return result
}

export async function readContent(
  c: Transaction,
  owner: ContentOwner,
  revision?: number,
): Promise<ContentDocument | undefined> {
  if (revision === undefined)
    return (await readContents(c, [owner])).get('recordId' in owner ? owner.recordId : owner.messageId)
  const { rows } = await c.db.query(
    `select visible_content(c) as document from content_revisions c where ${matchOwner} and revision=$4`,
    [...keys(owner), revision],
  )
  return rows[0] && projectContent(rows[0].document)
}

export async function saveDraft(
  { db }: Transaction,
  runId: string,
  attempt: number,
  sequence: number,
  document: ContentDocument,
) {
  const validated = submission(document)
  if (validated.sections) fail(422, 'CONTENT_SCOPE_DRAFT')
  const run = await db.query(
    `select from runs where id=$1 and actor_id=principal() and content_attempt=$2 and data->>'scope'='write' and status='running' and lease_until>clock_timestamp() for update`,
    [runId, attempt],
  )
  if (!run.rowCount) fail(409, 'CONTENT_LEASE_LOST')
  const saved = await db.query(
    `insert into content_drafts(run_id,attempt,sequence,document) values($1,$2,$3,$4)
    on conflict(workspace_id,run_id,attempt) do update set sequence=excluded.sequence,document=excluded.document
    where content_drafts.sequence<excluded.sequence or (content_drafts.sequence=excluded.sequence and content_drafts.document=excluded.document)`,
    [runId, attempt, sequence, validated],
  )
  if (!saved.rowCount) fail(409, 'VERSION_CONFLICT')
}

export async function readDraft({ db }: Transaction, runId: string, attempt: number) {
  const { rows } = await db.query<{ sequence: number; document: ContentDocument }>(
    `select sequence,document from content_drafts where run_id=$1 and attempt=$2`,
    [runId, attempt],
  )
  const row = rows[0]
  return row && { sequence: row.sequence, document: projectContent(row.document) }
}
