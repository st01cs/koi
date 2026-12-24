import { z } from 'zod'
import { decision, propose, type Ref, type Skill } from '../../../../packages/operations/memory.ts'
import { type Context, fail } from '../../core.ts'
import { current, human, read, scope } from './lifecycle.ts'

export const eligible = `m.visibility='bot' and m.kind='method' and m.version=s.memory_version and m.state='active' and ${current} and cardinality(m.evidence)>=2`
export const join = `from bot_skills s join bot_memories m on (s.workspace_id,s.bot_id,s.project_id,s.memory_id)=(m.workspace_id,m.bot_id,m.project_id,m.id) where s.bot_id=$1 and s.project_id=$2`
const columns = `s.id,s.version,s.actor_id as "actorId",s.reviewer_id as "reviewerId",s.memory_id as "memoryId",s.memory_version as "memoryVersion",s.tools,s.state,(${eligible}) as "sourceValid"`
export async function listSkills(c: Context, botId: string, projectId: string) {
  return (
    await c.db.query<Skill>(
      `select ${columns} ${join} and (m.bot_id<>principal() or (m.state='active' and ${current})) order by s.id,s.version desc`,
      [botId, projectId],
    )
  ).rows
}

function checkTools(tools: string[]) {
  if (tools.some((t) => !['issue.read', 'memory.read'].includes(t))) fail(403, 'SKILL_TOOL_DENIED')
}
export async function proposal(c: Context) {
  const { projectId, memoryId, memoryVersion, skillId, baseVersion, tools } = propose.parse(c.body)
  const botId = await scope(c, projectId, true)
  checkTools(tools)
  const m = await read(c, botId, projectId, memoryId, true)
  if (
    m.visibility !== 'bot' ||
    m.version !== memoryVersion ||
    m.kind !== 'method' ||
    m.evidence.length < 2 ||
    m.state !== 'active' ||
    m.expired
  )
    fail(409, 'SKILL_EVIDENCE_REQUIRED')
  if (skillId) {
    const latest = (
      await c.db.query(
        `select version from bot_skills where bot_id=$1 and project_id=$2 and id=$3 order by version desc limit 1 for update`,
        [botId, projectId, skillId],
      )
    ).rows[0]
    if (!latest || latest.version !== baseVersion) fail(409, 'SKILL_VERSION_CONFLICT')
  } else if (baseVersion !== undefined) fail(422, 'SKILL_ID_REQUIRED')
  const { rows } = await c.db.query<Ref>(
    `insert into bot_skills(bot_id,project_id,id,version,memory_id,memory_version,tools)
    values($1,$2,coalesce($3,uuidv7()),$4,$5,$6,$7) returning id,version`,
    [botId, projectId, skillId, (baseVersion ?? 0) + 1, memoryId, memoryVersion, tools],
  )
  const ref = rows[0]!
  await c.event('skill.propose', null, { botId, projectId, ...ref })
  return ref
}
const transitions = {
  approve: ['pending', 'approved'],
  reject: ['pending', 'rejected'],
  validate: ['approved', 'validated'],
  install: ['validated', 'enabled'],
  disable: ['enabled', 'disabled'],
  rollback: ['disabled', 'enabled'],
} as const
export async function review(c: Context) {
  const { projectId, version, action } = decision.parse(c.body)
  const botId = await scope(c, projectId, true)
  const id = z.uuid().parse(c.params.skillId)
  const values = [botId, projectId, id, version]
  const row = (
    await c.db.query<Skill>(`select ${columns} ${join} and s.id=$3 and s.version=$4 for update of m,s`, values)
  ).rows[0]
  if (!row) fail(404, 'SKILL_NOT_FOUND')
  if (row.actorId === c.actor.id && action !== 'disable') fail(403, 'SKILL_INDEPENDENCE_REQUIRED')
  human(c)
  const [before, state] = transitions[action]
  if (row.state !== before) fail(409, 'SKILL_STATE_CONFLICT')
  if (!['reject', 'disable'].includes(action)) {
    if (!row.sourceValid) fail(409, 'SKILL_EVIDENCE_REQUIRED')
    checkTools(row.tools)
  }
  if (state === 'enabled')
    await c.db.query(
      `update bot_skills set state='disabled' where bot_id=$1 and project_id=$2 and id=$3 and state='enabled'`,
      values.slice(0, 3),
    )
  await c.db.query(
    `update bot_skills set state=$5,reviewer_id=coalesce(reviewer_id,principal()) where bot_id=$1 and project_id=$2 and id=$3 and version=$4`,
    [...values, state],
  )
  await c.event('skill.' + action, null, { projectId, botId, id, version })
  return { id, version, state }
}
