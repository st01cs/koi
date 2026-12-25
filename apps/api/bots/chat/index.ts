import { isDeepStrictEqual } from 'node:util'
import {
  contentSummary,
  parseContent,
  projectContent,
  readContent,
  readPreviews,
  saveContent,
} from '../../../../modules/content/index.ts'
import { contentDetail } from '../../thread-content.ts'
import { z } from 'zod'
import {
  type Chat,
  type ChatMessage,
  changeMessage,
  openChat,
  sendMessage,
} from '../../../../packages/operations/chat.ts'
import { type Context, fail, project, type Register } from '../../core.ts'
import { convert } from './convert.ts'
import { chatAgents, enqueue, jobStatusSql, registerTest } from './queue/index.ts'

export async function tick(c: Context) {
  if (c.workspace.botModel) await c.db.query('select expire_chats()')
}

const columns = `r.id,r.project_id as "projectId",r.participant_ids as "participantIds",r.topic,r.temporary,r.cursor,
  r.cursor>coalesce((select cursor from chat_reads where room_id=r.id),0) as unread`
async function room(c: Context, write = false) {
  const {
    rows: [row],
  } = await c.db.query<Chat>(
    `select ${columns} from chat_rooms r where r.id=$1 for ${write ? 'update' : 'share'} of r`,
    [z.uuid().parse(c.params.conversationId)],
  )
  if (!row) fail(404, 'CHAT_NOT_FOUND')
  return row
}

// A project grant never grants room membership. Recheck every recipient before sharing scoped data.
async function recipients(c: Context, ids: string[], projectId: string | null) {
  const { rows } = await c.db.query<{ id: string; type: string }>(
    `select m.actor_id as id,m.type from members m
    left join bots b using(workspace_id,actor_id)
    where m.actor_id=any($1) and m.status='active' and m.role in ('member','admin','viewer')
    and (m.type='human' or b.kind='ordinary' and b.state='active')
    and not exists(select from project_roles p where p.actor_id=m.actor_id and p.project_id=$2 and p.role='none')
    order by m.actor_id for share of m`,
    [ids, projectId],
  )
  if (rows.length !== ids.length) fail(403, 'CHAT_RECIPIENT_DENIED')
  return rows
}

async function open(c: Context) {
  const { participantIds, topic, projectId, temporary = false } = openChat.parse(c.body)
  const ids = [...new Set([c.actor.id, ...participantIds])].sort()
  if (ids.length < 2) fail(422, 'CHAT_PARTICIPANT_REQUIRED')
  if (projectId) await project(c, projectId)
  await recipients(c, ids, projectId ?? null)
  const {
    rows: [chat],
  } = await c.db.query(
    `insert into chat_rooms(participant_ids,project_id,topic,temporary) values($1,$2,$3,$4)
    on conflict(participant_ids,project_id,workspace_id) where cardinality(participant_ids)=2 and not temporary and topic is null
    do update set topic=null returning id`,
    [ids, projectId, topic, temporary],
  )
  return chat
}

async function advance(c: Context, id: string) {
  const {
    rows: [row],
  } = await c.db.query<{ cursor: number }>(
    `update chat_rooms set cursor=cursor+1,last_activity=clock_timestamp() where id=$1 returning cursor`,
    [id],
  )
  if (!row) fail(404, 'CHAT_NOT_FOUND')
  return row.cursor
}

async function watch(c: Context) {
  const chat = await room(c)
  const after = z.coerce
    .number()
    .int()
    .min(0)
    .max(chat.cursor)
    .parse(c.query.after ?? 0)
  const { rows } = await c.db.query<ChatMessage & { changed: number }>(
    `select m.id,m.actor_id as "actorId",m.body as text,m.position,m.changed,m.version,m.state,
    m.reply_to as "replyTo",m.visual_preview as content,m.previous_report as "previousReportId",m.resolved,m.wake_ids as "wakeIds",
    ${jobStatusSql} as "jobStatus",j.expires_at as "expiresAt",
    array(select issue_id from chat_sources s where s.room_id=m.room_id and s.message_id=m.id order by issue_id) as "issueIds",
    case when r.id is not null then jsonb_build_object('id',r.id,'kind',r.kind,'issueId',r.issue_id,'status',r.data->>'status',
    'toId',r.data->>'toId','question',coalesce(r.data->>'question',r.data->>'reason',r.data->>'summary'),
    'tool',r.data->>'tool','target',r.data->>'target','version',r.data->'version') end as card
    from chat_messages m left join chat_jobs j on j.room_id=m.room_id and j.message_id=m.id
    left join records r on r.id=m.record_id and r.project_id=$3
    where m.room_id=$1 and m.changed>$2 order by m.changed limit 101`,
    [chat.id, after, chat.projectId],
  )
  const more = rows.length > 100
  const items = rows.slice(0, 100)
  const documents = await readPreviews(
    c,
    items.filter((m) => m.state === 'complete' && !m.card).map((m) => ({ roomId: chat.id, messageId: m.id })),
  )
  for (const item of items) {
    const document = documents.get(item.id)
    if (document && 'deferred' in document) {
      item.contentDeferred = true
      delete item.content
    } else if (document) item.content = document
    else if (item.content) item.content = { ...projectContent(item.content), interactive: false }
    else delete item.content
  }
  return { items, cursor: more ? rows[99]!.changed : chat.cursor, more }
}

async function send(c: Context) {
  const input = sendMessage.parse(c.body)
  if ((input.agentId && input.run !== true) || (input.model && !input.agentId)) fail(422, 'CHAT_SELECTION_REQUIRES_RUN')
  const chat = await room(c, true)
  const members = await recipients(c, chat.participantIds, chat.projectId)
  if (input.content !== undefined && process.env.KOI_VISUAL_SUBMIT === '0') fail(403, 'VISUAL_SUBMIT_DISABLED')
  const document = input.content === undefined ? undefined : parseContent(input.content)
  if (document?.sections && (input.stream || input.run)) fail(422, 'CONTENT_SCOPE_DRAFT')
  if (document) input.text = contentSummary(document)
  if (!input.text?.trim() && !input.recordId && !input.stream) fail(422, 'CHAT_EMPTY')
  if (input.recordId && (input.stream || input.text)) fail(422, 'CHAT_CARD_ONLY')
  if (input.previousReportId) {
    const previous = await readContent(c, { roomId: chat.id, messageId: input.previousReportId })
    const own = await c.db.query(
      `select from chat_messages where room_id=$1 and id=$2 and actor_id=principal() and state='complete'`,
      [chat.id, input.previousReportId],
    )
    if (
      !own.rowCount ||
      !previous?.blocks.some((b) => b.type === 'visual') ||
      !document?.blocks.some((b) => b.type === 'visual') ||
      input.stream
    )
      fail(409, 'CHAT_REPORT_UNAVAILABLE')
  }
  const targets = new Set(input.mentionIds)
  const summon = input.summon || (!document && /(?:^|\s)@bots\b/i.test(input.text ?? ''))
  if (summon && !(c.admin && c.actor.type === 'human')) fail(403, 'CHAT_SUMMON_DENIED')
  if (input.replyTo) {
    const {
      rows: [parent],
    } = await c.db.query(
      `select actor_id from chat_messages where room_id=$1 and id=$2 and reply_to is null and state='complete' and not resolved`,
      [chat.id, input.replyTo],
    )
    if (!parent) fail(409, 'CHAT_THREAD_UNAVAILABLE')
    targets.add(parent.actor_id)
  }
  if (input.recordId) {
    const {
      rows: [card],
    } = await c.db.query(
      `select data->>'toId' as recipient from records where id=$1 and project_id=$2 and issue_id is not null
      and kind in ('decision','approval','blocker','handoff','tool_request') and (actor_id=principal() or data->>'toId'=principal()::text)`,
      [input.recordId, chat.projectId],
    )
    if (!card) fail(403, 'CHAT_CARD_DENIED')
    if (card.recipient) targets.add(card.recipient)
  }
  for (const id of targets) if (!chat.participantIds.includes(id)) fail(403, 'CHAT_RECIPIENT_DENIED')
  const wakeIds = members
    .filter((m) => m.id !== c.actor.id && m.type === 'bot' && (members.length === 2 || summon || targets.has(m.id)))
    .map((m) => m.id)
  if (input.run && (chat.projectId || input.stream || input.recordId || summon || wakeIds.length !== 1))
    fail(422, 'CHAT_RUN_REQUIRES_ONE_BOT_AND_NO_PROJECT')
  const cursor = await advance(c, chat.id)
  const {
    rows: [message],
  } = await c.db.query(
    `insert into chat_messages(room_id,body,reply_to,record_id,state,wake_ids,position,changed,visual_preview,previous_report)
    values($1,$2,$3,$4,$5,$6,$7,$7,$8,$9) returning id,version,state`,
    [
      chat.id,
      input.text ?? null,
      input.replyTo,
      input.recordId,
      input.stream ? 'streaming' : 'complete',
      wakeIds,
      cursor,
      input.stream ? document : null,
      input.previousReportId,
    ],
  )
  if (document && !input.stream) await saveContent(c, { roomId: chat.id, messageId: message.id }, document)
  await c.event('chat.sent', null, { projectId: chat.projectId })
  if (input.run !== true) return { ...message, cursor }
  const job = await enqueue(c, {
    botId: wakeIds[0]!,
    roomId: chat.id,
    messageId: message.id,
    agentId: input.agentId,
    model: input.model,
  })
  return { ...message, cursor, jobId: job.id }
}

type StoredMessage = Pick<
  ChatMessage,
  'id' | 'actorId' | 'version' | 'text' | 'state' | 'replyTo' | 'resolved' | 'wakeIds'
> & { recordId: string | null; preview?: ChatMessage['content'] }
async function message(c: Context, chat: Chat) {
  const {
    rows: [row],
  } = await c.db.query<StoredMessage>(
    `select id,actor_id as "actorId",visual_preview as preview,body as text,version,state,reply_to as "replyTo",resolved,record_id as "recordId",wake_ids as "wakeIds"
    from chat_messages where room_id=$1 and id=$2`,
    [chat.id, z.uuid().parse(c.params.messageId)],
  )
  if (!row) fail(404, 'CHAT_MESSAGE_NOT_FOUND')
  return row
}

export function transition(m: StoredMessage, change: z.infer<typeof changeMessage>, actor: string) {
  const { action, version, text } = change
  const live = m.state === 'streaming' || m.state === 'background'
  if (actor !== m.actorId && !(action === 'stop' && live)) fail(403, 'CHAT_AUTHOR_REQUIRED')
  if (m.version !== version || m.state === 'withdrawn') fail(409, 'CHAT_STALE')
  if (text !== undefined && !['edit', 'append', 'finish'].includes(action)) fail(422, 'CHAT_UNEXPECTED_TEXT')
  switch (action) {
    case 'withdraw':
      return { ...m, state: 'withdrawn', text: null, wakeIds: [], recordId: null }
    case 'edit':
      if (m.state === 'complete' && !m.recordId && text?.trim()) return { ...m, text }
      break
    case 'resolve':
    case 'reopen':
      if (!m.replyTo && m.state === 'complete' && m.resolved !== (action === 'resolve'))
        return { ...m, resolved: action === 'resolve' }
      break
    case 'stop':
      if (live) return { ...m, state: 'stopped' }
      break
    case 'background':
      if (m.state === 'streaming') return { ...m, state: 'background' }
      break
    case 'retry':
      if (m.state === 'stopped') return { ...m, state: 'streaming', text: null }
      break
    case 'append':
    case 'finish': {
      const body = change.content === undefined ? (m.text ?? '') + (text ?? '') : (text ?? '')
      if (live && body.length <= 16000 && (action === 'finish' ? body.trim() : text))
        return { ...m, text: body, state: action === 'finish' ? 'complete' : m.state }
      break
    }
  }
  fail(409, 'CHAT_INVALID_TRANSITION')
}

async function change(c: Context) {
  const input = changeMessage.parse(c.body)
  const chat = await room(c, true)
  const before = await message(c, chat)
  if (input.content !== undefined && !['edit', 'append', 'finish'].includes(input.action))
    fail(422, 'CHAT_UNEXPECTED_CONTENT')
  let document = input.content === undefined ? undefined : parseContent(input.content)
  if (before.preview && (input.action === 'append' || input.action === 'finish')) {
    const old = before.preview
    if (!document) {
      document = parseContent({
        ...old,
        blocks: input.text ? [...old.blocks, { type: 'text', text: input.text }] : old.blocks,
      })
    } else if (
      !isDeepStrictEqual(old.blocks, document.blocks.slice(0, old.blocks.length)) ||
      Object.entries(old.datasets ?? {}).some(([key, rows]) => !isDeepStrictEqual(rows, document?.datasets?.[key]))
    )
      fail(409, 'CHAT_PREVIEW_CHANGED')
  }
  if (document) {
    if (document.sections && input.action === 'append') fail(422, 'CONTENT_SCOPE_DRAFT')
    if (process.env.KOI_VISUAL_SUBMIT === '0') fail(403, 'VISUAL_SUBMIT_DISABLED')
    input.content = document
    input.text = contentSummary(document)
  }
  const next = transition(before, input, c.actor.id)
  if (input.action !== 'withdraw' && input.action !== 'stop') await recipients(c, chat.participantIds, chat.projectId)
  if (
    before.replyTo &&
    input.action === 'retry' &&
    !(
      await c.db.query(`select from chat_messages where room_id=$1 and id=$2 and state='complete' and not resolved`, [
        chat.id,
        before.replyTo,
      ])
    ).rowCount
  )
    fail(409, 'CHAT_THREAD_UNAVAILABLE')
  if (input.action === 'withdraw') {
    const { rows } = await c.db.query(
      `select id from chat_messages where room_id=$1 and reply_to=$2 and state in ('streaming','background')`,
      [chat.id, before.id],
    )
    for (const reply of rows) {
      await c.db.query(
        `update chat_messages set state='stopped',body=null,wake_ids='{}',version=version+1,changed=$3 where room_id=$1 and id=$2`,
        [chat.id, reply.id, await advance(c, chat.id)],
      )
    }
  }
  const cursor = await advance(c, chat.id)
  const {
    rows: [result],
  } = await c.db.query(
    `update chat_messages set body=$3,state=$4,resolved=$5,record_id=$6,wake_ids=$7,
    previous=case when $4='withdrawn' then '{}'::text[] when $8 then array_append(previous,body) else previous end,
    visual_preview=$10,version=version+1,changed=$9 where room_id=$1 and id=$2 returning id,state,version`,
    [
      chat.id,
      next.id,
      next.text,
      next.state,
      next.resolved,
      next.recordId,
      next.wakeIds,
      input.action === 'edit',
      cursor,
      input.action === 'append' ? document : before.preview,
    ],
  )
  if (document && next.state === 'complete')
    await saveContent(c, { roomId: chat.id, messageId: before.id }, document, result.version)
  await c.event('chat.' + input.action, null, { projectId: chat.projectId })
  return { ...result, cursor }
}

async function delegate(c: Context) {
  const chat = await room(c)
  const source = await message(c, chat)
  if (c.actor.type !== 'bot' || source.state !== 'complete' || !source.wakeIds.includes(c.actor.id))
    fail(403, 'CHAT_DELEGATION_DENIED')
  const issue = await c.issue(z.uuid().parse(c.query.issueId))
  if (chat.projectId && chat.projectId !== issue.projectId) fail(403, 'CHAT_DELEGATION_DENIED')
  // Include all participants so forwarding via a reply cannot expand the original audience.
  await recipients(c, chat.participantIds, issue.projectId)
  return {
    basis: 'delegated',
    requesterId: source.actorId,
    botId: c.actor.id,
    issue: { id: issue.id, key: issue.key, title: issue.title, status: issue.status },
  }
}

export function register(add: Register) {
  registerTest(add)
  const root = '/conversations'
  const path = root + '/:conversationId'
  add('GET', root, async (c) => {
    const { rows: items } = await c.db.query<Chat>(
      `select ${columns} from chat_rooms r order by last_activity desc,id desc`,
    )
    return { items, total: items.length }
  })
  add('POST', root, open)
  add('GET', path + '/agents', async (c) => {
    const chat = await room(c)
    const botId = z.uuid().toLowerCase().parse(c.query.botId)
    if (
      chat.projectId ||
      !chat.participantIds.includes(botId) ||
      c.actor.type !== 'human' ||
      !['admin', 'member'].includes(c.actor.role)
    )
      fail(403, 'CHAT_RUN_DENIED')
    await recipients(c, chat.participantIds, null)
    const items = await chatAgents(c.db, botId)
    return { items, total: items.length }
  })
  add('GET', path + '/messages', watch)
  add('POST', path + '/messages', send)
  add('PATCH', path + '/messages/:messageId', change)
  add('GET', path + '/messages/:messageId/content', async (c) => {
    const chat = await room(c)
    const row = await message(c, chat)
    if (row.state !== 'complete') fail(404, 'CONTENT_NOT_FOUND')
    return contentDetail(c, { roomId: chat.id, messageId: row.id })
  })
  add('GET', path + '/messages/:messageId/context', delegate)
  add('POST', path + '/read', async (c) => {
    const chat = await room(c)
    const cursor = z.int().min(0).max(chat.cursor).parse(c.body.cursor)
    await c.db.query(
      `insert into chat_reads(room_id,cursor) values($1,$2) on conflict(workspace_id,room_id,actor_id) do update set cursor=greatest(excluded.cursor,chat_reads.cursor)`,
      [chat.id, cursor],
    )
    return { ok: true }
  })
  add('POST', path + '/convert', async (c) => convert(c, await room(c, true)))
}
