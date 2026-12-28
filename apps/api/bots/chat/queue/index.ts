import type { PoolClient } from 'pg'
import { z } from 'zod'
import { contentSummary, parseContent, saveContent } from '../../../../../modules/content/index.ts'
import {
  type ChatAgent,
  type ChatJob,
  type ChatResult,
  liveTestPrompt,
  testAgent,
  textOnlyPrompt,
} from '../../../../../packages/operations/chat.ts'
import { disabledVisualComponents, visualGenerationEnabled } from '../../../../../packages/operations/visual.ts'
import { type Context, fail, type Register } from '../../../core.ts'
import { bot } from '../../access.ts'
import { eligibleChat, inventory, overview } from '../../routing/inventory.ts'

type Request = { botId: string } & (
  | { agentId: string }
  | { roomId: string; messageId: string; agentId: string | undefined; model: string | undefined }
)
type Job = {
  id: string
  bot_id: string
  agent_id: string
  runner_id: string
  requester_id: string
  room_id: string | null
  message_id: string | null
  profile: string
  fingerprint: string
  engine: string
  model: string
  expires_at: Date
}

export const jobStatusSql = `case when j.status in ('queued','running') and j.expires_at<=clock_timestamp() then 'expired' else j.status end`

async function available(db: PoolClient, botId: string) {
  return (await inventory(db, { botId })).filter((entry) => overview(entry).capabilities.chat)
}

export async function chatAgents(db: PoolClient, botId: string): Promise<ChatAgent[]> {
  return (await available(db, botId)).map(({ agentId, name, model, isDefault }) => ({
    agentId,
    name,
    model,
    isDefault,
  }))
}

// Pin one authorized placement. A later change of account, model or device never reroutes a paid request.
export async function enqueue(c: Context, input: Request) {
  if (c.migrating || c.actor.type !== 'human' || !['admin', 'member'].includes(c.actor.role))
    fail(403, 'CHAT_RUN_DENIED')
  const test = !('messageId' in input)
  const options = await available(c.db, input.botId)
  const route = input.agentId
    ? options.find((o) => o.agentId === input.agentId)
    : (options.find((o) => o.isDefault) ?? options[0])
  if (!route || (!test && input.model && input.model !== route.model)) fail(409, 'CHAT_AGENT_UNAVAILABLE')
  const {
    rows: [job],
  } = await c.db.query<{ id: string; status: 'queued' }>(
    `insert into chat_jobs(bot_id,agent_id,runner_id,device_generation,config_version,connection_id,connection_generation,
        profile,fingerprint,engine,model,room_id,message_id)
     select p.bot_id,p.agent_id,p.runner_id,d.generation,a.version,m.id,m.generation,p.profile,p.fingerprint,$6,$7,$8,$9
     from agent_placements p join routing_devices d on d.id=p.runner_id
     join agent_config_revisions a on a.bot_id=p.bot_id and a.agent_id=p.agent_id
     join routing_connections m on m.bot_id=p.bot_id and m.id=a.connection_id
     where p.bot_id=$1 and p.agent_id=$2 and p.runner_id=$3 and p.profile=$4 and p.fingerprint=$5
       and d.report->>'isolated'='true' and a.version=$10
     returning id,status`,
    [
      input.botId,
      route.agentId,
      route.runnerId,
      route.profile,
      route.fingerprint,
      route.engine,
      route.model,
      test ? null : input.roomId,
      test ? null : input.messageId,
      route.version,
    ],
  )
  if (!job) fail(409, 'CHAT_AGENT_UNAVAILABLE')
  await c.event(test ? 'agent.test.requested' : 'chat.requested', null, { agentId: route.agentId, botId: input.botId })
  return job
}

export function registerTest(add: Register) {
  const path = '/bots/:botId/onboarding/:agentId/test'
  add('POST', path, async (c) => {
    testAgent.parse(c.body)
    const { id: botId } = await bot(c, c.params.botId!, 'manage')
    return enqueue(c, { botId, agentId: z.uuid().parse(c.params.agentId) })
  })
  add('GET', path, async (c) => {
    const { id: botId } = await bot(c, c.params.botId!, 'manage')
    const {
      rows: [row],
    } = await c.db.query(
      `select j.id,coalesce(${jobStatusSql},'untested') as status,j.test_failure_reason as reason from agent_placements p
       join routing_devices d on d.id=p.runner_id
       left join chat_jobs j on j.bot_id=p.bot_id and j.agent_id=p.agent_id and j.message_id is null
         and j.fingerprint=p.fingerprint and j.device_generation=d.generation
         and exists(select from jsonb_array_elements(d.report->'profiles') as local(item)
           where local.item->>'key'=p.profile and local.item->>'fingerprint'=j.fingerprint and local.item->>'engine'=j.engine
             and (p.policy='fixed' or coalesce(local.item->>'model','local')=j.model))
         and exists(select from routing_connections m where m.bot_id=p.bot_id and m.id=j.connection_id
           and m.generation=j.connection_generation)
         and j.config_version=(select max(version) from agent_config_revisions where bot_id=p.bot_id and agent_id=p.agent_id)
       where p.bot_id=$1 and p.agent_id=$2 and p.state<>'detached' order by j.id desc limit 1`,
      [botId, z.uuid().parse(c.params.agentId)],
    )
    if (!row) fail(404, 'AGENT_NOT_FOUND')
    return row.reason ? row : { id: row.id, status: row.status }
  })
}

async function authorized(db: PoolClient, job: Job, existing: boolean) {
  // The report holds the device lock. Share routing's Bot lock when reserving the last slot.
  const locked = await db.query(`select state from bots where actor_id=$1 for update skip locked`, [job.bot_id])
  if (!locked.rowCount) {
    if (existing) fail(409, 'CHAT_REPORT_RETRY')
    return 'busy'
  }
  if (locked.rows[0].state !== 'active') return false
  const options = await eligibleChat(db, job.runner_id, existing)
  if (
    !options.some(
      (a) =>
        a.botId === job.bot_id &&
        a.agentId === job.agent_id &&
        a.profile === job.profile &&
        a.fingerprint === job.fingerprint &&
        a.engine === job.engine &&
        a.model === job.model,
    )
  )
    return false
  const {
    rows: [route],
  } = await db.query<{ free: boolean; budget: boolean }>(
    `select least(m.capacity-u.bot_load,limits.slots-u.bot_load,(a.config->>'slots')::int-u.agent_load,
       (conn.spec->>'slots')::int-u.connection_load,d.slots-u.device_load,(d.report->>'slots')::int-u.device_load)>0
       and not (select busy from profile_load(j.runner_id,j.fingerprint)) as free,
       limits.daily_runs is null or limits.daily_runs>u.daily as budget
     from chat_jobs j join routing_devices d on d.id=j.runner_id and d.generation=j.device_generation
     join agent_config_revisions a on a.bot_id=j.bot_id and a.agent_id=j.agent_id and a.version=j.config_version
     join routing_connections conn on conn.id=j.connection_id and conn.bot_id=j.bot_id and conn.generation=j.connection_generation
     join members m on m.actor_id=j.bot_id join bots b on b.actor_id=j.bot_id
     join members h on h.actor_id=j.requester_id
     left join routing_budgets limits on limits.bot_id=j.bot_id
     cross join lateral routing_load(j.bot_id,j.agent_id,j.runner_id,null,j.connection_id) u
     where j.id=$1 and j.expires_at>clock_timestamp() and not exists(
       select from agent_config_revisions later where later.agent_id=j.agent_id and later.version>j.config_version)
       and h.type='human' and h.status='active' and h.role in ('member','admin')
       and m.type='bot' and m.status='active' and m.role in ('member','admin') and b.kind='ordinary'
       and (j.message_id is not null or h.role='admin' or h.actor_id=any(b.maintainer_ids))
       and d.report->>'isolated'='true' and d.report->'modes' ? 'scratch'
     for share of h,m,conn`,
    [job.id],
  )
  if (!route || (!existing && !route.budget)) return false
  return !existing && !route.free ? 'busy' : true
}

// Only the Bot pinned to this job can read the message through room RLS. No history or project data leaves koi.
async function source(db: PoolClient, job: Job) {
  if (!job.room_id) return { prompt: liveTestPrompt, thread: null }
  // Wait for an in-flight edit before taking the snapshot used to read the prompt.
  await db.query('select from chat_rooms where id=$1 for update', [job.room_id])
  const {
    rows: [row],
  } = await db.query<{ prompt: string; thread: string }>(
    `select m.body as prompt,coalesce(m.reply_to,m.id) as thread from chat_rooms r
     join chat_messages m on m.room_id=r.id
     where r.id=$1 and r.project_id is null and m.id=$2 and m.actor_id=$3 and m.actor_id=any(r.participant_ids)
       and principal()=any(m.wake_ids) and m.version=1 and m.state='complete' and not m.resolved
       and (m.reply_to is null or exists(select from chat_messages parent where parent.room_id=r.id and parent.id=m.reply_to
         and parent.state='complete' and not parent.resolved))
       and not exists(select from unnest(r.participant_ids) p where not exists(
         select from members v left join bots b using(workspace_id,actor_id) where v.actor_id=p and v.status='active'
           and v.role in ('admin','member','viewer') and (v.type='human' or b.kind='ordinary' and b.state='active')))`,
    [job.room_id, job.message_id, job.requester_id],
  )
  return row
}

function botDocument(input: unknown) {
  for (let repairs = 0; ; repairs++) {
    try {
      const parsed = parseContent(input)
      return parsed.sections ? undefined : parsed
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'INVALID_CONTENT' && 'path' in error))
        throw error
      const match = /^blocks\.(\d+)\.source$/.exec(String(error.path))
      if (
        repairs === 2 ||
        !match ||
        !input ||
        typeof input !== 'object' ||
        !('blocks' in input) ||
        !Array.isArray(input.blocks)
      )
        return undefined
      const blocks = [...input.blocks]
      const index = Number(match[1])
      const block = blocks[index]
      if (block?.type !== 'visual' || typeof block.summary !== 'string') return undefined
      blocks[index] = { type: 'text', text: block.summary }
      input = { ...input, blocks }
    }
  }
}

async function processJob(db: PoolClient, job: Job, result?: ChatResult): Promise<ChatJob | null> {
  const allowed = await authorized(db, job, !!result)
  if (allowed === 'busy') return null
  await db.query(`select set_config('app.actor_id',$1,true)`, [job.bot_id])
  const message = allowed ? await source(db, job) : null
  const test = !job.room_id
  const textOnly = !!message && textOnlyPrompt(message.prompt)
  const visual = !test && !textOnly && visualGenerationEnabled(process.env)
  const document =
    message && visual && result && 'text' in result && result.content !== undefined
      ? botDocument(result.content)
      : undefined
  const reply = document
    ? contentSummary(document)
    : result && 'text' in result && (result.content === undefined || textOnly)
      ? result.text
      : null
  const success = reply && (!test || reply === 'OK')
  const next = !message ? 'failed' : !result ? 'running' : success ? 'passed' : 'failed'
  let reason = null
  if (test && next === 'failed') {
    if (!message || !result) reason = 'denied'
    else reason = 'error' in result ? (result.reason ?? result.error) : 'response'
  }
  const changed = await db.query(
    `update chat_jobs set status=$2,test_failure_reason=$3,started_at=case when $2='running' then clock_timestamp() else started_at end
     where id=$1 and expires_at>clock_timestamp()`,
    [job.id, next, reason],
  )
  if (changed.rowCount) {
    if (!test) {
      const {
        rows: [room],
      } = await db.query<{ cursor: number }>(
        `update chat_rooms set cursor=cursor+$2,last_activity=case when $2=2 then clock_timestamp() else last_activity end
         where id=$1 returning cursor`,
        [job.room_id, next === 'passed' ? 2 : 1],
      )
      if (room) {
        await db.query(`update chat_messages set changed=$3 where room_id=$1 and id=$2`, [
          job.room_id,
          job.message_id,
          room.cursor - (next === 'passed' ? 1 : 0),
        ])
        if (next === 'passed') {
          const {
            rows: [created],
          } = await db.query(
            `insert into chat_messages(room_id,body,reply_to,state,position,changed) values($1,$2,$3,'complete',$4,$4) returning id`,
            [job.room_id, reply, message!.thread, room.cursor],
          )
          if (document) await saveContent({ db }, { roomId: job.room_id!, messageId: created.id }, document)
        }
      }
    }
    await db.query(`insert into events(action,actor_id,data) values($1,principal(),$2)`, [
      (test ? 'agent.test.' : 'chat.') + next,
      { schemaVersion: 2, actorType: 'bot', agentId: job.agent_id },
    ])
  }
  await db.query(`select set_config('app.actor_id','',true)`)
  if (!changed.rowCount || next !== 'running' || !message) return null
  return {
    id: job.id,
    agentId: job.agent_id,
    botId: job.bot_id,
    profile: job.profile,
    fingerprint: job.fingerprint,
    engine: job.engine,
    model: job.model,
    prompt: message.prompt,
    visual,
    visualDisabled: visual ? disabledVisualComponents(process.env) : [],
    test,
    expiresAt: job.expires_at.toISOString(),
  }
}

// Called in the authenticated device report transaction. A lost response expires, never replays a paid call.
export async function reportChat(db: PoolClient, runnerId: string, result?: ChatResult): Promise<ChatJob | null> {
  if (result) {
    const {
      rows: [job],
    } = await db.query<Job>(
      `select * from chat_jobs where runner_id=$1 and id=$2 and status='running' and expires_at>clock_timestamp() for update`,
      [runnerId, result.id],
    )
    if (job) await processJob(db, job, result)
  }
  const {
    rows: [job],
  } = await db.query<Job>(
    `select j.* from chat_jobs j join routing_devices d on d.id=j.runner_id
     where j.runner_id=$1 and j.status='queued' and j.expires_at>clock_timestamp() and d.report->>'accepting'='true'
     order by j.id limit 1 for update of j skip locked`,
    [runnerId],
  )
  return job ? processJob(db, job) : null
}
