import { z } from 'zod'
import { deliveryActions } from '../../../../modules/execution/index.ts'
import type { DeliveryView } from '../../../../packages/operations/delivery.ts'
import { camel, project, type Register } from '../../core.ts'
import { bot } from '../access.ts'

export function register(add: Register) {
  deliveryActions(add)
  add('GET', '/bots/:botId/delivery', async (c) => {
    const { id } = await bot(c, c.params.botId!)
    const projectId = z.uuid().optional().parse(c.query.projectId)
    if (projectId) await project(c, projectId)
    const issues = (
      await c.db.query(
        `select id,key,title,assignment,revision,version from issues where assignee_id=$1 and ($2::uuid is null or project_id=$2) order by updated_at desc limit 100`,
        [id, projectId],
      )
    ).rows
    const ids = issues.map((i) => i.id)
    const runs = (
      await c.db.query(`select * from runs where actor_id=$1 and issue_id=any($2) order by id desc limit 200`, [
        id,
        ids,
      ])
    ).rows.map(camel<DeliveryView['runs'][number]>)
    const records = (
      await c.db.query(
        `select * from records where issue_id=any($1) and kind in ('delivery_intent','checkpoint','guidance','tool_request','reconciliation','submission','review') order by id desc limit 300`,
        [ids],
      )
    ).rows.map(camel<DeliveryView['records'][number]>)
    const stops = c.admin
      ? (
          await c.db.query(
            `select scope,target_id as "targetId" from delivery_stops s where stopped and case scope
              when 'project' then exists(select from projects where id=s.target_id)
              when 'run' then exists(select from runs where id=s.target_id)
              when 'activity' then exists(select from runs where data->>'activityId'=s.target_id::text)
              when 'binding' then exists(select from routing_bindings b join projects p on p.id=b.project_id where b.id=s.target_id)
              else true end order by stopped_at desc limit 100`,
          )
        ).rows
      : []
    return { issues, runs, records, stops } satisfies DeliveryView
  })
}
