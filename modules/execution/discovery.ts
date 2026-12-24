import { z } from 'zod'
import { type Context, camel, type Register, readiness } from '../../apps/api/core.ts'
import type { Issue, RecordItem, Run } from '../../packages/contracts/index.ts'
import { load, member, parse, uuid } from './common.ts'

async function brief(c: Context) {
  const { projectId, limit, offset } = parse(
    z.object({
      projectId: uuid.optional(),
      limit: z.coerce.number().int().min(1).max(500).default(50),
      offset: z.coerce.number().int().nonnegative().default(0),
    }),
    c.query,
  )
  const m = await member(c, c.actor.id, 'read')
  const active = await load(c)
  const args = [c.workspace.id, c.actor.id, projectId]
  const assigned = (
    await c.db.query(
      `select i.*,${readiness} from issues i where i.workspace_id=$1 and i.assignee_id=$2
    and ($3::uuid is null or i.project_id=$3) and i.status not in ('Done','Canceled') order by i.rank,i.id limit 500`,
      args,
    )
  ).rows.map(camel<Issue>)
  const rows =
    m.role === 'viewer' || active >= m.capacity
      ? []
      : (
          await c.db.query(
            `with candidates as (
    select i.*,${readiness} from issues i where i.workspace_id=$1 and (i.assignee_id is null or (i.assignee_id=$2 and i.assignment='accepted'))
    and ($3::uuid is null or i.project_id=$3)
    and to_jsonb($4::text[]) @> coalesce(nullif(i.fields->'requiredCapabilities','null'::jsonb),'[]'::jsonb)
    and not exists(select from runs r where r.issue_id=i.id and (r.status='suspended' or (r.status='running' and r.lease_until>clock_timestamp()))))
    select *,count(*) over()::int total from candidates where ready order by array_position(array['Urgent','High','Medium','Low','None'],priority),rank,id
    limit $5 offset $6`,
            [...args, m.capabilities, limit, offset],
          )
        ).rows
  const items = rows.map(({ total, ...row }) => ({
    ...camel<Issue>(row),
    reasons: ['ready', `priority:${row.priority}`, 'capability_match', row.assignee_id ? 'accepted' : 'unassigned'],
  }))
  const pending = (
    await c.db.query(
      `select * from records where workspace_id=$1 and kind='notification' and data->>'toId'=$2
    and data->>'status'='open' and ($3::uuid is null or project_id=$3) order by id desc limit 100`,
      [c.workspace.id, c.actor.id, projectId],
    )
  ).rows.map(camel<RecordItem>)
  return { items, total: rows[0]?.total ?? 0, assigned, pending, active, capacity: m.capacity }
}
const options = z.object({
  budget: z.coerce.number().int().positive().max(64000000).default(128000),
  detail: z.enum(['brief', 'standard', 'detailed']).default('standard'),
  offset: z.coerce.number().int().nonnegative().default(0),
  since: z.iso.datetime({ offset: true }).optional(),
})
async function context(c: Context) {
  await member(c, c.actor.id, 'read')
  const issue = await c.issue(parse(z.string().min(1), c.params.ref))
  const { budget, detail, offset, since } = parse(options, c.query)
  const related = await c.db.query(
    `select id,key,title,status,revision,version,parent_id,updated_at from issues where workspace_id=$1 and
    (id=any($2::uuid[]) or parent_id=$3 or id=$4) order by id`,
    [c.workspace.id, issue.blockedBy, issue.id, issue.parentId],
  )
  const visible = new Set(related.rows.map((row) => row.id))
  issue.blockedBy = issue.blockedBy.filter((id) => visible.has(id))
  if (!visible.has(issue.parentId)) issue.parentId = null
  for (const row of related.rows) if (row.parent_id !== issue.id && !visible.has(row.parent_id)) row.parent_id = null
  const dependencies = related.rows.filter((row) => issue.blockedBy.includes(row.id)).map(camel)
  const relations = related.rows.filter((row) => !issue.blockedBy.includes(row.id)).map(camel)
  const { rows } = await c.db.query(
    `with history as (
    select 'records' as section,id,updated_at,to_jsonb(r) as item from records r where workspace_id=$1 and
      ((issue_id=$2 and kind in ('doc','comment','blocker','decision','handoff','checkpoint','memory','submission','verification','review','artifact','attachment','approval','guidance','tool_request','tool_use','delivery_intent','reconciliation'))
      or (issue_id is null and kind='doc' and (project_id=$3 or project_id is null)))
      and (kind<>'memory' or actor_id=$4 or data->>'shared'='true')
    union all select 'runs',id,updated_at,to_jsonb(x) from runs x where workspace_id=$1 and issue_id=$2)
    select *,count(*) over()::int total from history where ($5::timestamptz is null or updated_at>$5) order by updated_at desc,id desc offset $6 limit 501`,
    [c.workspace.id, issue.id, issue.projectId, c.actor.id, since, offset],
  )
  const records: RecordItem[] = [],
    runs: Run[] = []
  const total: number = rows[0]?.total ?? offset
  const header = { issue, dependencies, relations, revision: issue.revision }
  const headerSize = Buffer.byteLength(JSON.stringify(header))
  if (headerSize > budget || detail === 'brief') {
    const { id, key, title, status, assigneeId, revision, version, ready } = issue
    const brief = { id, key, title, status, assigneeId, revision, version, ready }
    return {
      issue: brief,
      revision,
      records,
      runs,
      omitted: total - offset + 1,
      detail: 'brief',
      next: { offset, detail: 'detailed', budget: Math.max(budget, headerSize + 128000), since },
    }
  }
  let used = headerSize,
    count = 0
  let minimumBudget = used
  const limit = detail === 'standard' ? 100 : 500
  for (const row of rows) {
    const item = camel<RecordItem | Run>(row.item)
    const size = Buffer.byteLength(JSON.stringify(item))
    minimumBudget = headerSize + size
    if (count >= limit || used + size > budget) break
    if (row.section === 'records') records.push(item as RecordItem)
    else runs.push(item as Run)
    count++
    used += size
  }
  const omitted = total - offset - count
  const next = omitted
    ? { offset: offset + count, detail: 'detailed', budget: Math.max(budget, minimumBudget), since }
    : null
  return { ...header, records, runs, omitted, next, used, detail }
}
export function discovery(add: Register) {
  add('GET', '/brief', brief)
  add('GET', '/work/next', brief)
  add('GET', '/issues/:ref/context', context)
}
