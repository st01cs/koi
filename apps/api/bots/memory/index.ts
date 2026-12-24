import { z } from 'zod'
import { history, type Memory, search } from '../../../../packages/operations/memory.ts'
import { camel, type Register } from '../../core.ts'
import { preview } from './context.ts'
import { create, current, edit, fields, read, scope, visible } from './lifecycle.ts'
import { listSkills, proposal, review } from './skills.ts'

export { manifest, executionNotes } from './context.ts'

export function register(add: Register) {
  const root = '/bots/:botId/memory'
  const skills = '/bots/:botId/skills'
  add('GET', root, async (c) => {
    const { projectId, q, tag, kind, actorId, issueId, since, view, offset } = search.parse(c.query)
    const botId = await scope(c, projectId)
    const { rows } = await c.db.query(
      `select ${fields} from bot_memories where bot_id=$1 and project_id=$2 and ${visible}
    and ($3='all' or ($3='active' and state='active' and ${current}) or ($3='review' and state in ('candidate','disputed')))
    and ($4::text is null or strpos(lower(content),lower($4))>0) and ($5::text is null or $5=any(tags))
    and ($6::text is null or kind=$6) and ($7::uuid is null or actor_id=$7) and ($8::uuid is null or issue_id=$8)
    and ($9::timestamptz is null or created_at>=$9) order by (state='active') desc,pinned desc,strpos(lower(content),lower($4)),updated_at desc,id limit 51 offset $10`,
      [botId, projectId, view, q, tag, kind, actorId, issueId, since, offset ?? 0],
    )
    return {
      items: rows.slice(0, 50).map(camel<Memory>),
      more: rows.length > 50,
      skills: await listSkills(c, botId, projectId),
    }
  })
  add('POST', root, create)
  add('PATCH', root + '/:memoryId', edit)
  add('GET', root + '/context', preview)
  add('GET', root + '/:memoryId/history', async (c) => {
    const { projectId } = history.parse(c.query)
    const botId = await scope(c, projectId)
    const id = z.uuid().parse(c.params.memoryId)
    const memory = await read(c, botId, projectId, id)
    const { rows: items } = await c.db.query(
      `select version,editor_id as "editorId",updated_at as "updatedAt",action,content,expires_at as "expiresAt" from bot_memory_history where bot_id=$1 and id=$2 and ($3::int is null or version=$3) order by version desc`,
      [botId, id, c.actor.type === 'bot' ? memory.version : null],
    )
    const { rows: runs } = await c.db.query(
      `select r.id from runs r join issues i on i.id=r.issue_id where i.project_id=$1 and r.actor_id=$2 and r.data @> $3::jsonb`,
      [projectId, botId, { manifest: { memories: [{ id }] } }],
    )
    return { items, runs }
  })
  add('GET', root + '/organize', async (c) => {
    const { projectId } = history.parse(c.query)
    const botId = await scope(c, projectId)
    const { rows: items } = await c.db.query(
      `with recent as (select id,version,content,state,visibility,not ${current} expired,cardinality(evidence) checks,kind
    from bot_memories where bot_id=$1 and project_id=$2 and ${visible} and state not in ('archived','forgotten') order by updated_at desc,id limit 100)
    select id,version,expired,count(*) over(partition by visibility,lower(trim(content)))>1 as duplicate,
    (state in ('candidate','disputed','stale')) as review,(state='active' and checks>=2 and not expired and kind='method' and visibility='bot') as "skillCandidate" from recent`,
      [botId, projectId],
    )
    return { items }
  })
  add('POST', skills, proposal)
  add('PATCH', skills + '/:skillId', review)
}
