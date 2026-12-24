import { z } from 'zod'
import type { Issue } from '../../../../packages/contracts/index.ts'
import { context, type Manifest, type Ref } from '../../../../packages/operations/memory.ts'
import { type Context, fail } from '../../core.ts'
import { current, scope } from './lifecycle.ts'
import { eligible, join } from './skills.ts'

const capacity = 65536
async function assemble(c: Context, issue: Issue, agentId?: string, budget = capacity): Promise<Manifest> {
  if (!issue.assigneeId) fail(409, 'BOT_ASSIGNMENT_REQUIRED')
  const botId = await scope(c, issue.projectId, false, issue.assigneeId)
  const { rows: files } = await c.db.query<Ref & { bytes: number }>(
    `select distinct on(path) path id,version,octet_length(content) bytes from bot_home_versions
    where bot_id=$1 and path in ('SOUL.md','AGENTS.md') order by path,version desc`,
    [botId],
  )
  if (files.length !== 2) fail(409, 'CONTEXT_FILES_REQUIRED')
  let remaining =
    budget -
    Buffer.byteLength(JSON.stringify([issue.title, issue.description, issue.criteria])) -
    files.reduce((sum, f) => sum + f.bytes, 0)
  if (remaining < 0) fail(409, 'CONTEXT_BUDGET_EXCEEDED')
  const { rows } = await c.db.query<Ref & { bytes: number }>(
    `select id,version,octet_length(content) bytes from bot_memories
    where bot_id=$1 and project_id=$2 and visibility='bot' and state='active' and ${current}
    order by pinned desc,(issue_id=$3) desc nulls last,updated_at desc,id limit 100`,
    [botId, issue.projectId, issue.id],
  )
  const memories: Ref[] = []
  for (const { id, version, bytes } of rows)
    if (bytes <= remaining) {
      memories.push({ id, version })
      remaining -= bytes
    }
  const skills: Ref[] = []
  if (agentId) {
    const revision = (
      await c.db.query(
        `select config from agent_config_revisions where bot_id=$1 and agent_id=$2 order by version desc limit 1`,
        [botId, agentId],
      )
    ).rows[0]
    if (!revision?.config.enabled) fail(409, 'CONTEXT_AGENT_UNAVAILABLE')
    const { rows } = await c.db.query<Ref>(
      `select s.id,s.version ${join} and ${eligible} and s.state='enabled' and s.id::text=any($3::text[])
      and s.tools <@ $4::text[] and s.memory_id=any($5::uuid[]) order by s.id`,
      [botId, issue.projectId, revision.config.skills, revision.config.tools, memories.map((m) => m.id)],
    )
    skills.push(...rows)
  }
  return { files: files.map(({ id, version }) => ({ id, version })), memories, skills }
}
export async function manifest(c: Context, issue: Issue) {
  return assemble(c, issue, z.uuid().optional().parse(c.body.agentId))
}
export async function preview(c: Context) {
  const { projectId, issueId, agentId, budget } = context.parse(c.query)
  const issue = await c.issue(issueId)
  if (issue.projectId !== projectId || issue.assigneeId !== c.params.botId) fail(404, 'ISSUE_NOT_FOUND')
  return assemble(c, issue, agentId, budget)
}

// Materialize only the selected versions at lease redemption. Never store their bodies on the Run.
export async function executionNotes(c: Context, projectId: string, selection: unknown) {
  const refs = z
    .array(z.object({ id: z.uuid(), version: z.int().positive() }))
    .max(100)
    .parse((selection as Manifest).memories)
  const { rows } = await c.db.query(
    `select m.id,m.version,m.content from rows from (jsonb_to_recordset($1::jsonb) as (id uuid,version int)) with ordinality as x(id,version,ord)
 join bot_memories m using(id,version) where m.bot_id=principal() and m.project_id=$2 and m.state='active' and m.visibility='bot' and ${current} order by x.ord for share of m`,
    [JSON.stringify(refs), projectId],
  )
  if (rows.length !== refs.length) fail(409, 'MEMORY_VERSION_CONFLICT')
  return rows
}
