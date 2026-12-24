import { z } from 'zod'
import { flow, confirm, type Stage } from '../../../../packages/operations/activity.ts'
import { fail, type Context } from '../../core.ts'
import { allowed } from './schedules.ts'

type Plan = {
  primary_id: string
  bot_id: string
  project_id: string
  stages: Stage[]
  stage: number
  state: string
  results: string[]
}
async function primary(c: Context, id: string, botId: string) {
  const row = (
    await c.db.query(
      `select r.issue_id,i.project_id,cardinality(i.blocked_by)>0 as blockers,exists(select from issues where parent_id=i.id) as children
   from runs r join issues i on i.id=r.issue_id join activity_policies p on p.bot_id=r.actor_id and p.project_id=i.project_id and p.level>=2
   where r.id=$1 and r.actor_id=$2 and r.status='running' and r.data->>'scope'='write' and r.data->>'primaryId' is null
    and r.lease_until>clock_timestamp() and i.assignee_id=$2 and i.assignment='accepted' and i.status not in ('Done','Canceled')
    and i.fields#>'{jira,automation}' is distinct from 'false'::jsonb for update of r`,
      [id, botId],
    )
  ).rows[0]
  if (row && (await allowed(c, botId, row.project_id, c.actor.id))) return row
}
async function advance(c: Context, plan: Plan) {
  const { primary_id: id, bot_id: botId, stages } = plan
  const run = await primary(c, id, botId)
  let { stage, state, results } = plan
  if (!run) state = 'stopped'
  else {
    if (state === 'running') {
      const node = stages[stage]!
      const { rows } = await c.db.query(
        `select status,data->>'agentId' as agent,data->>'reconciliationId' as result from runs where data->>'primaryId'=$1 and data->>'stage'=$2`,
        [id, stage],
      )
      if (
        rows.some((r) => ['lost', 'canceled'].includes(r.status)) ||
        node.agentIds.some(
          (agent) => rows.filter((r) => r.agent === agent && r.status === 'failed').length > node.retries,
        )
      )
        state = 'failed'
      else if (
        node.agentIds.every((agent) => rows.some((r) => r.agent === agent && r.status === 'succeeded' && r.result))
      ) {
        results = [...new Set([...results, ...rows.flatMap((r) => (r.result ? [r.result] : []))])]
        stage++
        state = 'next'
      } else return plan
    }
    if (state === 'next') {
      while (stage < stages.length) {
        const node = stages[stage]!
        if (node.condition === 'always' || (node.condition === 'has-children' ? run.children : run.blockers)) break
        stage++
      }
      state = stage === stages.length ? 'complete' : stages[stage]!.confirm ? 'confirm' : 'running'
    }
  }
  await c.db.query(`update activity_flows set stage=$2,state=$3,results=$4 where primary_id=$1`, [
    id,
    stage,
    state,
    results,
  ])
  if (run) await c.event('activity.stage', run.issue_id, { primaryId: id, botId, stage, state, results })
  return { ...plan, stage, state, results }
}
export async function planFlow(c: Context, botId: string) {
  const { primaryId, stages } = flow.parse(c.body)
  const run = await primary(c, primaryId, botId)
  if (!run) fail(409, 'PRIMARY_UNAVAILABLE')
  const agents = new Set(stages.flatMap((stage) => stage.agentIds))
  if (
    stages.some((s) => new Set(s.agentIds).size !== s.agentIds.length) ||
    (await c.db.query('select from agent_configs where bot_id=$1 and agent_id=any($2)', [botId, [...agents]]))
      .rowCount !== agents.size
  )
    fail(422, 'INVALID_STAGE_AGENTS')
  if ((await c.db.query(`select from runs where data->>'primaryId'=$1`, [primaryId])).rowCount)
    fail(409, 'HELPERS_ALREADY_STARTED')
  const { rows } = await c.db.query<Plan>(
    `insert into activity_flows(primary_id,bot_id,project_id,stages,state) values($1,$2,$3,$4,'next') returning *`,
    [primaryId, botId, run.project_id, JSON.stringify(stages)],
  )
  const { stage, state } = await advance(c, rows[0]!)
  return { primaryId, stage, state }
}
export async function confirmFlow(c: Context, botId: string) {
  const id = z.uuid().parse(c.params.id),
    { stage, reason } = confirm.parse(c.body)
  const run = await primary(c, id, botId)
  if (!run) fail(409, 'PRIMARY_UNAVAILABLE')
  if (
    !(
      await c.db.query(
        `update activity_flows set state='running' where primary_id=$1 and bot_id=$2 and state='confirm' and stage=$3`,
        [id, botId, stage],
      )
    ).rowCount
  )
    fail(409, 'STALE_STAGE')
  await c.event('activity.confirmed', run.issue_id, { primaryId: id, botId, stage, reason })
  return { state: 'running', stage }
}
export async function progressFlows(c: Context) {
  const { rows } = await c.db.query<Plan>(
    `select * from activity_flows where state in ('running','confirm') and project_id in(select id from projects) order by checked_at,primary_id limit 32 for update skip locked`,
  )
  if (rows.length)
    await c.db.query(`update activity_flows set checked_at=clock_timestamp() where primary_id=any($1)`, [
      rows.map((r) => r.primary_id),
    ])
  for (const row of rows)
    if (row.state === 'running' || !(await primary(c, row.primary_id, row.bot_id))) await advance(c, row)
}
