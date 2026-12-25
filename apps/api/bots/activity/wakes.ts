import { z } from 'zod'
import { response, resume, wake } from '../../../../packages/operations/activity.ts'
import { fail, type Context } from '../../core.ts'
import { pending } from './assignment/policy.ts'
import { allowed, activityAccess } from './schedules.ts'

type Wake = {
  id: string
  bot_id: string
  actor_id: string
  issue_id: string | null
  room_id: string | null
  project_id: string | null
  chain_id: string | null
  source: string
  source_id: string
  state: string
}
type Chain = {
  id: string
  pair: string[] | null
  rounds: number
  depth: number
  idle: number
  progress: string | null
  derived: number
  reason: string | null
  initiator: string
  last_id: string | null
}
export function advance(
  chain: Pick<Chain, 'pair' | 'rounds' | 'depth' | 'idle' | 'progress' | 'derived'>,
  sender: string,
  target: string,
  progress: string,
) {
  const pair = [sender, target].sort(),
    depth = chain.depth + 1
  const rounds = chain.pair?.join() === pair.join() ? chain.rounds + 1 : 1
  const idle = chain.progress === progress ? chain.idle + 1 : 0
  const reason =
    depth >= 10 ? 'depth' : rounds >= 6 ? 'pair' : chain.derived >= 20 ? 'derived' : idle >= 3 ? 'no-progress' : null
  return { pair, depth, rounds, idle, reason }
}
async function alert(c: Context, w: Wake, reason: string) {
  // Never publish private conversation identifiers in workspace events or notifications.
  const ids = (
    await c.db.query(
      `select distinct m.actor_id from bots b join members m on m.actor_id=b.actor_id or m.actor_id=any(b.maintainer_ids)
    where b.actor_id in ($1,$2) and m.status='active' and not exists(select from project_roles p where p.actor_id=m.actor_id and p.project_id=$3 and p.role='none')`,
      [w.bot_id, w.actor_id, w.project_id],
    )
  ).rows
  for (const row of ids)
    await c.record(
      'notification',
      { toId: row.actor_id, read: false, title: `Bot activity paused: ${reason}` },
      w.issue_id,
      w.project_id,
    )
}
async function live(c: Context, w: Wake) {
  if (!(await allowed(c, w.bot_id, w.project_id, w.actor_id, w.id))) return null
  if (!w.issue_id) return { progress: 'chat', ready: true }
  if (w.source === 'review.changes') {
    // Manual starts lock the issue before consuming the wake. Only lock the issue at dispatch.
    const { rows } = await c.db.query(`select i.revision,i.status,i.assignment ${pending} and w.id=$1`, [w.id])
    const issue = rows[0]
    return issue ? { progress: `${issue.revision}:${issue.status}:${issue.assignment}`, ready: true } : null
  }
  const issue = await c.issue(w.issue_id, true)
  if (
    issue.projectId !== w.project_id ||
    ['Done', 'Canceled'].includes(issue.status) ||
    (issue.fields.jira as { automation?: boolean } | undefined)?.automation === false
  )
    return null
  if (w.source.startsWith('issue.') && issue.assigneeId !== w.bot_id) return null
  if (w.source === 'issue.assigned' && issue.assignment !== 'pending') return null
  if (
    w.source.startsWith('record.') &&
    !(
      await c.db.query(
        `select from events e join records r on r.id::text=e.data->>'recordId' where e.id=$1 and r.issue_id=$2 and r.data->>'status'='open' and r.data->>'toId'=$3`,
        [w.source_id, issue.id, w.bot_id],
      )
    ).rowCount
  )
    return null
  return {
    progress: `${issue.revision}:${issue.status}:${issue.assignment}`,
    ready: issue.ready || w.source.startsWith('record.') || w.source === 'issue.assigned',
  }
}
async function deliver(c: Context, w: Wake) {
  const current = await live(c, w)
  if (!current?.ready) {
    // A temporary stop may predate the first delivery. Never retry a revoked assignment.
    if (
      !current &&
      (w.source === 'issue.assigned' || w.source === 'review.changes') &&
      (await activityAccess(c, w.bot_id, w.project_id, w.actor_id, w.id)) === 'paused' &&
      (await c.db.query(`select 1 ${pending} and w.id=$1`, [w.id])).rowCount
    ) {
      await c.db.query(
        `update activity_wakes set state='blocked',reason='ACTIVITY_DENIED',due_at=clock_timestamp()+interval '5 seconds' where id=$1`,
        [w.id],
      )
      return
    }
    await c.db.query(`update activity_wakes set state=$2,due_at=clock_timestamp()+interval '60 seconds' where id=$1`, [
      w.id,
      current ? 'blocked' : 'stale',
    ])
    return
  }
  const scope = w.issue_id ?? w.room_id
  const automatic = !!(await c.db.query('select from bots where actor_id=$1', [w.actor_id])).rowCount
  let chain = (
    await c.db.query<Chain>(
      `select * from activity_chains where scope_id=$1 and (id=$2 or ($2::uuid is null and $3)) order by id desc limit 1 for update`,
      [scope, w.chain_id, automatic],
    )
  ).rows[0]
  if (!chain)
    chain = (
      await c.db.query<Chain>(
        `insert into activity_chains(scope_id,origin_id,initiator) values($1,$2,$3) returning *`,
        [scope, w.source_id, w.actor_id],
      )
    ).rows[0]!
  if (chain.initiator !== w.actor_id && !(await allowed(c, w.bot_id, w.project_id, chain.initiator))) {
    await c.db.query(`update activity_wakes set state='stale',reason='revoked' where id=$1`, [w.id])
    return
  }
  const step = automatic ? advance(chain, w.actor_id, w.bot_id, current.progress) : chain
  const reason = chain.reason ?? step.reason
  if (!chain.reason)
    await c.db.query(
      `update activity_chains set depth=$2,pair=$3,rounds=$4,idle=$5,progress=$6,reason=$7,last_id=$8 where id=$1`,
      [chain.id, step.depth, step.pair, step.rounds, step.idle, current.progress, reason, w.id],
    )
  await c.db.query(
    `update activity_wakes set state=$2,chain_id=$3,parent_id=coalesce(parent_id,$4),reason=$5,
  run_id=case when source<>'review.changes' then (select id from runs where issue_id=$6 and actor_id=$7
    and status='running' and lease_until>clock_timestamp() and data->>'primaryId' is null limit 1) end
  where id=$1`,
    [w.id, reason ? 'paused' : 'ready', chain.id, chain.last_id, reason, w.issue_id, w.bot_id],
  )
  if (reason && !chain.reason) await alert(c, w, reason)
  // The first deadline wins. Keep every original source for traceability and never mix requesters.
  if (!w.source.startsWith('record.') && w.source !== 'review.changes')
    await c.db.query(
      `update activity_wakes set state='merged',merged_into=$1,chain_id=$2
   where id<>$1 and state='queued' and bot_id=$3 and actor_id=$4 and project_id is not distinct from $5 and issue_id is not distinct from $6
   and room_id is not distinct from $7 and source=$8 and chain_id is not distinct from $9`,
      [w.id, chain.id, w.bot_id, w.actor_id, w.project_id, w.issue_id, w.room_id, w.source, w.chain_id],
    )
}
export async function dueWakes(c: Context) {
  const { rows } = await c.db.query<Wake>(
    `select * from activity_wakes where state in ('queued','blocked') and due_at<=clock_timestamp() and (project_id is null or project_id in(select id from projects)) order by due_at,id limit 64 for update skip locked`,
  )
  for (const row of rows) {
    if (
      (await c.db.query(`select from activity_wakes where id=$1 and state in ('queued','blocked')`, [row.id])).rowCount
    )
      await deliver(c, row)
  }
}
export async function request(c: Context, botId: string) {
  const { issueId, priority } = wake.parse(c.body)
  const issue = await c.issue(issueId, true)
  if (
    c.actor.type !== 'human' ||
    (priority === 'urgent' && !c.admin) ||
    !(await allowed(c, botId, issue.projectId, c.actor.id))
  )
    fail(403, 'ACTIVITY_DENIED')
  if (
    (issue.fields.jira as { automation?: boolean } | undefined)?.automation === false ||
    ['Done', 'Canceled'].includes(issue.status)
  )
    fail(409, 'ISSUE_UNAVAILABLE')
  await c.event('bot.wake', issueId, { toId: botId, priority })
  const row = (
    await c.db.query(
      `select id,state,due_at as "dueAt" from activity_wakes where issue_id=$1 and bot_id=$2 and actor_id=principal() and source='bot.wake' order by id desc limit 1`,
      [issueId, botId],
    )
  ).rows[0]
  if (!row) fail(409, 'WAKE_UNAVAILABLE')
  return row
}
export async function respond(c: Context, botId: string) {
  const { wakeId, action } = response.parse(c.body)
  const w = (
    await c.db.query<Wake>(
      `select * from activity_wakes where bot_id=$1 and id=$2 and (project_id is null or project_id in(select id from projects)) and (room_id is null or room_id in(select id from chat_rooms)) for update`,
      [botId, wakeId],
    )
  ).rows[0]
  if (w?.state !== 'ready' || !(await live(c, w))?.ready) fail(409, 'STALE_WAKE')
  const chain = (await c.db.query<Chain>('select * from activity_chains where id=$1 for update', [w.chain_id])).rows[0]!
  if (chain.reason) fail(409, 'CHAIN_PAUSED')
  if (!(await allowed(c, botId, w.project_id, chain.initiator))) fail(403, 'ACTIVITY_DENIED')
  const p = (
    await c.db.query('select level,daily_creates from activity_policies where bot_id=$1 and project_id=$2 for update', [
      botId,
      w.project_id,
    ])
  ).rows[0]
  const level = p?.level ?? 1
  if (level < { ack: 0, draft: 1, request: 3, create: 4 }[action.type]) fail(403, 'AUTONOMY_LIMIT')
  const issueIds: string[] = []
  if (action.type !== 'ack') {
    if (!w.issue_id) fail(403, 'CHAT_SCOPE_REQUIRED')
    if (action.type === 'draft') await c.record('activity_draft', { title: action.title, wakeId }, w.issue_id)
    if (action.type === 'request') {
      if (action.toId === botId || !(await allowed(c, action.toId, w.project_id, botId))) fail(403, 'ACTIVITY_DENIED')
      await c.event('bot.wake', w.issue_id, {
        toId: action.toId,
        chainId: chain.id,
        parentId: w.id,
        reason: action.reason,
      })
    }
    if (action.type === 'create') {
      const titles = [action.title, ...action.additionalTitles]
      if (chain.derived + titles.length > 20) fail(409, 'DERIVED_LIMIT')
      // Match the issue writer's graph lock before deduplicating across Bots in this workspace.
      await c.db.query(`select pg_advisory_xact_lock(hashtextextended(tenant()::text,0))`)
      if (
        new Set(titles.map((t) => t.toLowerCase())).size !== titles.length ||
        (
          await c.db.query(
            `select from issues where project_id=$1 and lower(title) in (select lower(t) from unnest($2::text[]) t) limit 1`,
            [w.project_id, titles],
          )
        ).rowCount
      )
        fail(409, 'DUPLICATE_ISSUE')
      const daily = (
        await c.db.query(
          `select count(*)::int as n from events where project_id=$1 and actor_id=principal() and action='activity.created' and created_at>=date_trunc('day',now(),'UTC')`,
          [w.project_id],
        )
      ).rows[0].n
      if (daily + titles.length > p.daily_creates) fail(409, 'DAILY_LIMIT')
      for (const title of titles) {
        const issue = await c.create({
          projectId: w.project_id,
          title,
          description: action.reason,
          parentId: w.issue_id,
        })
        issueIds.push(issue.id)
        await c.event('activity.created', issue.id, {
          wakeId,
          chainId: chain.id,
          sourceId: w.source_id,
          botId,
          reason: action.reason,
        })
      }
      const derived = chain.derived + titles.length
      await c.db.query(
        `update activity_chains set derived=$2,reason=case when $2::int=20 then 'derived' end where id=$1`,
        [chain.id, derived],
      )
      if (derived === 20) await alert(c, w, 'derived')
    }
  }
  await c.db.query(`update activity_wakes set state='handled' where id=$1`, [w.id])
  if (w.issue_id)
    await c.event('activity.handled', w.issue_id, { wakeId, botId, action: action.type, chainId: chain.id })
  return { state: 'handled', issueId: issueIds[0], issueIds }
}
export async function recover(c: Context, botId: string) {
  const id = z.uuid().parse(c.params.id),
    { reason } = resume.parse(c.body)
  const w = (
    await c.db.query<Wake>(
      `select * from activity_wakes where bot_id=$1 and chain_id=$2 and (state='paused' or (state='handled' and exists(select from activity_chains ch where ch.id=$2 and ch.reason='derived'))) and (project_id is null or project_id in(select id from projects)) and (room_id is null or room_id in(select id from chat_rooms)) order by id desc limit 1 for update`,
      [botId, id],
    )
  ).rows[0]
  if (!w || !(await live(c, w))?.ready) fail(409, 'STALE_WAKE')
  if (
    !(
      await c.db.query(
        `update activity_chains set depth=0,rounds=0,idle=0,derived=0,reason=null where id=$1 and reason is not null`,
        [id],
      )
    ).rowCount
  )
    fail(409, 'CHAIN_NOT_PAUSED')
  await c.db.query(`update activity_wakes set state='stale' where chain_id=$1 and state='paused' and id<>$2`, [
    id,
    w.id,
  ])
  if (w.state === 'paused') await c.db.query(`update activity_wakes set state='ready',reason=null where id=$1`, [w.id])
  await c.event('activity.resumed', w.issue_id, {
    projectId: w.project_id,
    botId,
    reason,
    ...(w.issue_id ? { chainId: id } : {}),
  })
  return { resumed: true }
}
