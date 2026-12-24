import { changeBot, createBot } from '../../apps/api/bots/identity.ts'
import { fail, type Context } from '../../apps/api/core.ts'
import { attributionConflict, digest, origins, type Mapping, type Ticket } from './model.ts'
import type { Job } from './worker.ts'

export async function targets(c: Context, mapping: Mapping) {
  const ids = [...new Set(Object.values(mapping.identities))]
  if (!ids.length) return []
  if (c.workspace.botModel !== true) {
    const result = await c.db.query(`select actor_id from members where actor_id=any($1) and status='active'`, [ids])
    if (result.rowCount !== ids.length) fail(422, 'INVALID_IMPORT_IDENTITY')
    return []
  }
  const { rows } = await c.db.query<{ actor_id: string; type: string; status: string; state: string; kind: string }>(
    `select m.actor_id,m.type,m.status,b.state,b.kind from members m
     left join bots b on b.workspace_id=m.workspace_id and b.actor_id=m.actor_id
     where m.actor_id=any($1) and m.actor_id<>(select system_id from spaces where id=tenant())
       and not exists(select from agent_configs where agent_id=m.actor_id) for share of m`,
    [ids],
  )
  if (rows.length !== ids.length) fail(422, 'INVALID_IMPORT_IDENTITY')
  const drafts: string[] = []
  for (const row of rows) {
    if (row.type === 'human' && row.status === 'active') continue
    if (row.type !== 'bot' || row.kind !== 'ordinary') fail(422, 'INVALID_IMPORT_IDENTITY')
    if (row.state === 'draft') drafts.push(row.actor_id)
    else if (row.state !== 'active' || row.status !== 'active') fail(422, 'INVALID_IMPORT_IDENTITY')
  }
  return drafts.sort()
}

async function createDraft(c: Context, proposal: { name: string; username: string }) {
  const previous = c.migrating
  c.migrating = true
  try {
    const bot = await createBot(c, { name: proposal.name, username: proposal.username, state: 'draft' })
    if (bot.role !== 'none')
      await changeBot({ ...c, params: { id: bot.id }, body: { version: bot.version, role: 'none' } })
    return bot.id
  } finally {
    c.migrating = previous
  }
}

export async function confirmAttribution(c: Context, job: Job) {
  const { mapping, draftIds } = job.options
  if (!job.options.botModel || (await targets(c, mapping)).join() !== (draftIds ?? []).join())
    fail(409, 'IMPORT_IDENTITY_CHANGED')
  const proposals = mapping.draftBots ?? {}
  const sources = Object.keys(proposals)
  if (!sources.length) return
  if (c.body.createDraftBots !== true) fail(422, 'DRAFT_BOT_CONFIRMATION_REQUIRED')
  // Only resolve proposals used by writable rows. Keep a single ID across pages and retries.
  let after = 0
  const created = new Map<string, string>()
  for (;;) {
    const { rows } = await c.db.query<{ ordinal: number; ticket: Ticket; prior: Ticket | null }>(
      `select r.ordinal,r.ticket,p.ticket prior from jira_rows r
         left join jira_sources s on s.issue_id=r.issue_id
         left join jira_rows p on p.job_id=s.job_id and p.key=s.key and p.issue_id=s.issue_id
         where r.job_id=$1 and r.ordinal>$2 and r.status in ('create','update','skip')
         and (r.ticket @? '$.reporter.draft' or r.ticket @? '$.assignee.draft'
           or r.ticket @? '$.records[*].data.author.draft' or r.ticket @? '$.files[*].author.draft')
         order by r.ordinal limit 500`,
      [job.id, after],
    )
    const updates = []
    for (const { ordinal, ticket, prior } of rows) {
      after = ordinal
      if (prior && attributionConflict(prior, ticket)) fail(409, 'IMPORT_IDENTITY_CHANGED')
      let changed = false
      for (const author of origins(ticket)) {
        if (!author.draft || author.actorId || !Object.hasOwn(proposals, author.id)) continue
        if (!created.has(author.id)) created.set(author.id, await createDraft(c, proposals[author.id]!))
        author.actorId = created.get(author.id)!
        changed = true
      }
      if (changed) updates.push({ ordinal, ticket, fingerprint: digest(ticket) })
    }
    if (updates.length)
      await c.db.query(
        `update jira_rows r set ticket=u.ticket,fingerprint=u.fingerprint from
           jsonb_to_recordset($2::jsonb) as u(ordinal int,ticket jsonb,fingerprint text)
           where r.job_id=$1 and r.ordinal=u.ordinal`,
        [job.id, JSON.stringify(updates)],
      )
    if (rows.length < 500) break
  }
  if (sources.length !== created.size) fail(422, 'UNKNOWN_DRAFT_BOT_SOURCE')
  await c.db.query(`update jira_jobs set options=jsonb_set(options,'{mapping,identities}',$2::jsonb) where id=$1`, [
    job.id,
    { ...mapping.identities, ...Object.fromEntries(created) },
  ])
}
