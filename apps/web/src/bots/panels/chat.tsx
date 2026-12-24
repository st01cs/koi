import { idempotencyKey } from '../../idempotency.ts'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import type { Card, Chat, ChatFeed, ChatMessage, ChatPreview } from '../../../../../packages/operations/chat.ts'
import type { Page, RecordItem } from '../../../../../packages/sdk/index.ts'
import { Notice, useAction } from '../../ui.tsx'
import type { BotPanel, BotPanelProps } from '../panel.ts'

function Panel(props: BotPanelProps) {
  return (
    <Conversations
      key={`${props.client.workspace}:${props.actor.id}:${props.bot.id}:${props.project?.id}`}
      {...props}
    />
  )
}
function Conversations(props: BotPanelProps) {
  const { client, actor, actors, project, bot, t } = props
  const action = useAction()
  const [selected, select] = useState('')
  const [temporary, setTemporary] = useState(false)
  const rooms = useQuery({
    queryKey: [client.workspace, actor.id, bot.id, '/conversations'],
    queryFn: () => client.get<Page<Chat>>('/conversations'),
    refetchInterval: 6000,
    retry: false,
    gcTime: 0,
    staleTime: 0,
  })
  const name = (id: string) => actors.find((a) => a.id === id)?.name ?? id.slice(0, 8)
  const list = rooms.isSuccess && rooms.isFetchedAfterMount ? rooms.data.items : []
  const current = list.find((c) => c.id === selected)
  const candidates = actors.filter(
    (a) => a.id !== actor.id && a.status === 'active' && a.role !== 'none' && a.type !== 'agent',
  )
  return (
    <div className="w-stack" style={{ overflowWrap: 'anywhere' }}>
      <form
        className="w-stack"
        onSubmit={(e) => {
          e.preventDefault()
          const data = new FormData(e.currentTarget)
          action.run(async () => {
            const { id } = await client.post<{ id: string }>('/conversations', {
              participantIds: data.getAll('member'),
              temporary,
              topic: data.get('topic') || undefined,
              projectId: data.has('scope') ? project?.id : undefined,
            })
            await rooms.refetch()
            select(id)
          })
        }}
      >
        <fieldset className="b-maintainers">
          <legend>{t('选择成员 · 不授予项目访问权', 'Participants · no project access granted')}</legend>
          {candidates.map((a) => (
            <label key={a.id} className="w-row">
              <input type="checkbox" name="member" value={a.id} defaultChecked={a.id === bot.id} />
              {a.name}
            </label>
          ))}
        </fieldset>
        <div className="w-row wrap">
          <input
            className="w-grow"
            data-testid="chat-topic"
            name="topic"
            maxLength={120}
            placeholder={t('新主题，留空继续默认私聊', 'New topic, or leave blank for default chat')}
          />
          {project && (
            <label className="w-row">
              <input data-testid="chat-scope" type="checkbox" name="scope" />
              {project.key}
            </label>
          )}
          <label className="w-row">
            <input
              type="checkbox"
              data-testid="chat-temporary"
              checked={temporary}
              onChange={(e) => setTemporary(e.target.checked)}
            />
            {t('临时会话', 'Temporary')}
          </label>
          <button type="submit" className="w-btn primary" data-testid="chat-open" disabled={action.busy}>
            {t('打开会话', 'Open chat')}
          </button>
        </div>
        {temporary && (
          <small className="b-note">
            {t(
              '闲置 24 小时后清除正文，不写入记忆。保留必要审计和已确认的业务记录。此入口不调用外部模型。',
              'Text expires after 24 hours idle. No memory writes. Audit and confirmed records remain. This panel calls no external model.',
            )}
          </small>
        )}
      </form>
      <Notice error={action.error || rooms.error} />
      {list.length > 0 && (
        <select
          aria-label={t('我的会话', 'My chats')}
          data-testid="chat-room"
          value={current?.id ?? ''}
          onChange={(e) => select(e.target.value)}
        >
          <option value="">{t('选择会话', 'Choose chat')}</option>
          {list.map((r) => (
            <option key={r.id} value={r.id}>
              {r.unread ? '● ' : ''}
              {r.temporary ? t('临时 · ', 'Temporary · ') : ''}
              {r.topic ? `${r.topic} · ` : ''}
              {r.participantIds
                .filter((id) => id !== actor.id)
                .map(name)
                .join(', ')}
              {r.projectId ? ` · ${r.projectId === project?.id ? project.key : r.projectId.slice(0, 8)}` : ''}
            </option>
          ))}
        </select>
      )}
      {current && <Thread key={current.id} {...props} chat={current} name={name} />}
    </div>
  )
}

type ThreadProps = BotPanelProps & { chat: Chat; name: (id: string) => string }
function Thread(props: ThreadProps) {
  const { client, actor, bot, chat, name, t, openIssue, project, refresh } = props
  const path = '/conversations/' + chat.id
  const queryKey = [client.workspace, actor.id, bot.id, path + '/messages']
  const cache = useQueryClient()
  const feed = useQuery({
    queryKey,
    queryFn: async () => {
      const previous = cache.getQueryData<ChatFeed>(queryKey)
      const items = new Map(previous?.items.map((m) => [m.id, m]))
      let cursor = previous?.cursor ?? 0
      for (;;) {
        const page = await client.get<ChatFeed>(path + '/messages?after=' + cursor)
        for (const row of page.items) items.set(row.id, row)
        cursor = page.cursor
        if (!page.more)
          return { cursor, items: [...items.values()].sort((a, b) => a.position - b.position), more: false }
      }
    },
    refetchInterval: 2000,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  })
  const inbox = useQuery({
    queryKey: [...queryKey, 'inbox'],
    enabled: !!chat.projectId,
    queryFn: () => client.get<Page<RecordItem>>('/inbox?projectId=' + chat.projectId),
    retry: false,
    gcTime: 0,
  })
  const [text, setText] = useState('')
  const [reply, setReply] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const [titles, setTitles] = useState('')
  const [preview, setPreview] = useState<ChatPreview>()
  const attempt = useRef<{ input: string; key: string } | null>(null)
  const action = useAction()
  if (feed.isError) return <Notice error={feed.error} retry={() => feed.refetch()} />
  if (!feed.isFetchedAfterMount || !feed.data) return <p role="status">{t('正在同步…', 'Syncing…')}</p>
  const { items, cursor } = feed.data
  const projectId = chat.projectId ?? project?.id
  const writable = actor.role !== 'viewer'
  const run = (task: () => Promise<unknown>) =>
    action.run(async () => {
      try {
        await task()
      } finally {
        await feed.refetch()
        refresh()
      }
    })
  const change = (m: ChatMessage, action: string) =>
    run(() => client.patch(path + '/messages/' + m.id, { version: m.version, action }))
  const drafts = titles
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((title) => ({ title }))
  const eligible = (m: ChatMessage) => m.state === 'complete' && !!m.text
  const messageIds = items.filter((m) => eligible(m) && selected.includes(m.id)).map((m) => m.id)
  const convert = () =>
    run(async () => {
      const body = { drafts, projectId, messageIds }
      if (!preview) return setPreview(await client.post<ChatPreview>(path + '/convert', body))
      setPreview(undefined)
      const { issueIds } = await client.post<{ issueIds: string[] }>(path + '/convert', {
        ...body,
        confirmation: preview.confirmation,
      })
      setSelected([])
      setTitles('')
      openIssue(issueIds[0]!)
    })
  const parent = items.find((m) => m.id === reply && !m.resolved && m.state === 'complete')
  return (
    <div className="w-stack">
      <div className="w-row wrap">
        <strong className="w-grow">{chat.topic || chat.participantIds.map(name).join(' · ')}</strong>
        {chat.temporary && <small>{t('闲置 24 小时后清除', 'Expires after 24 hours idle')}</small>}
        {chat.unread && writable && (
          <button type="button" className="w-btn" onClick={() => run(() => client.post(path + '/read', { cursor }))}>
            {t('标为已读', 'Mark read')}
          </button>
        )}
      </div>
      <div data-testid="chat-messages" className="w-stack" style={{ maxHeight: '46vh', overflowY: 'auto' }}>
        {items.length === 0 && (
          <small>{t('还没有消息。消息不等于批准。', 'No messages yet. Messages are not approvals.')}</small>
        )}
        {items.map((m) => {
          const mine = m.actorId === actor.id
          return (
            <article
              key={m.id}
              style={{
                padding: 12,
                borderRadius: 10,
                marginLeft: m.replyTo ? 24 : 0,
                background: mine ? 'var(--tint)' : 'var(--bg)',
              }}
            >
              <div className="w-row wrap">
                <strong>{name(m.actorId)}</strong>
                {m.replyTo && <small>↳ #{items.find((p) => p.id === m.replyTo)?.position}</small>}
                <small>
                  #{m.position} · {m.state}
                  {m.resolved ? t(' · 已解决', ' · resolved') : ''}
                </small>
                {m.wakeIds.length > 0 && <small>@{m.wakeIds.map(name).join(', ')}</small>}
              </div>
              {m.state === 'withdrawn' ? (
                <small>{t('消息已撤回', 'Message withdrawn')}</small>
              ) : (
                <p style={{ whiteSpace: 'pre-wrap' }}>{m.text}</p>
              )}
              {m.card && <ActionCard {...props} card={m.card} run={run} />}
              <div className="w-row wrap">
                {m.issueIds.map((id) => (
                  <button type="button" className="w-btn" key={id} onClick={() => openIssue(id)}>
                    {t('工作项', 'Issue')} · {id.slice(0, 8)}
                  </button>
                ))}
                {writable && m.state !== 'withdrawn' && (
                  <>
                    {eligible(m) && projectId && (
                      <label className="w-row">
                        <input
                          type="checkbox"
                          checked={selected.includes(m.id)}
                          onChange={(e) => {
                            setPreview(undefined)
                            setSelected(e.target.checked ? [...selected, m.id] : selected.filter((id) => id !== m.id))
                          }}
                        />
                        {t('转工作项', 'Convert')}
                      </label>
                    )}
                    {!m.replyTo && m.state === 'complete' && !m.resolved && (
                      <button type="button" className="w-btn flat" onClick={() => setReply(m.id)}>
                        {t('回复', 'Reply')}
                      </button>
                    )}
                    {!m.replyTo && mine && m.state === 'complete' && (
                      <button
                        type="button"
                        className="w-btn flat"
                        onClick={() => change(m, m.resolved ? 'reopen' : 'resolve')}
                      >
                        {m.resolved ? t('重开线程', 'Reopen thread') : t('解决线程', 'Resolve thread')}
                      </button>
                    )}
                    {['streaming', 'background'].includes(m.state) && (
                      <button type="button" className="w-btn" onClick={() => change(m, 'stop')}>
                        {t('停止输出，不停止执行', 'Stop output only')}
                      </button>
                    )}
                    {mine && (
                      <button type="button" className="w-btn danger" onClick={() => change(m, 'withdraw')}>
                        {t('撤回', 'Withdraw')}
                      </button>
                    )}
                  </>
                )}
              </div>
            </article>
          )
        })}
      </div>
      {writable && (
        <form
          className="w-stack"
          onSubmit={(e) => {
            e.preventDefault()
            const data = new FormData(e.currentTarget)
            const form = e.currentTarget
            run(async () => {
              const body = data.get('card')
                ? { recordId: data.get('card') }
                : { text, replyTo: parent?.id, mentionIds: data.getAll('mention') }
              const input = JSON.stringify(body)
              if (attempt.current?.input !== input) attempt.current = { input, key: idempotencyKey() }
              await client.post(path + '/messages', body, attempt.current.key)
              attempt.current = null
              form.reset()
              setText('')
              setReply('')
            })
          }}
        >
          {parent && (
            <button type="button" className="w-btn" onClick={() => setReply('')}>
              {t('回复', 'Reply')} #{parent.position} · {name(parent.actorId)} ×
            </button>
          )}
          <textarea
            data-testid="chat-text"
            rows={3}
            maxLength={16000}
            placeholder={t('输入消息', 'Write a message')}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="w-row wrap">
            {chat.participantIds.length > 2 &&
              chat.participantIds
                .filter((id) => id !== actor.id)
                .map((id) => (
                  <label className="w-row" key={id}>
                    <input type="checkbox" name="mention" value={id} />@{name(id)}
                  </label>
                ))}
            {chat.projectId && !text && !parent && (
              <select
                className="w-grow"
                aria-label={t('待处理卡片', 'Pending card')}
                name="card"
                data-testid="chat-card"
              >
                <option value="">{t('选择待处理卡片', 'Select pending card')}</option>
                {inbox.isSuccess &&
                  inbox.data.items
                    .filter(
                      (n) =>
                        n.data.status === 'open' &&
                        n.data.recordId &&
                        ['decision', 'approval', 'tool_request', 'blocker', 'handoff'].includes(String(n.data.kind)),
                    )
                    .map((n) => (
                      <option key={n.id} value={String(n.data.recordId)}>
                        {String(n.data.title)}
                      </option>
                    ))}
              </select>
            )}
            <button type="submit" data-testid="chat-send" className="w-btn primary" disabled={action.busy}>
              {t('发送', 'Send')}
            </button>
          </div>
        </form>
      )}
      {messageIds.length > 0 && (
        <div className="w-stack b-note">
          <strong>
            {t(
              '只分享以下标题，每行一个，不复制原文',
              'Only these titles will be shared. One per line, no transcript.',
            )}
          </strong>
          <textarea
            rows={2}
            data-testid="chat-drafts"
            value={titles}
            onChange={(e) => {
              setTitles(e.target.value)
              setPreview(undefined)
            }}
          />
          {preview && (
            <p>
              {project?.id === projectId ? project?.name : projectId} · {preview.audienceIds.map(name).join(', ')} ·{' '}
              {t('可能重复', 'Possible duplicates')} {preview.duplicates}
            </p>
          )}
          <button
            type="button"
            className="w-btn"
            data-testid="chat-convert"
            disabled={action.busy || !drafts.length}
            onClick={convert}
          >
            {preview ? t('确认创建', 'Confirm creation') : t('预览受众与重复项', 'Preview audience and duplicates')}
          </button>
        </div>
      )}
      <Notice error={action.error} />
    </div>
  )
}

function ActionCard({
  card,
  actor,
  admin,
  t,
  openIssue,
  run,
  client,
}: ThreadProps & { card: Card; run: (task: () => Promise<unknown>) => void }) {
  const [answer, setAnswer] = useState('')
  const canAct = card.status === 'open' && actor.role !== 'viewer' && (card.toId === actor.id || (!card.toId && admin))
  return (
    <div className="w-stack b-note">
      <button type="button" className="w-btn" onClick={() => openIssue(card.issueId)}>
        {card.kind} · {card.status}
      </button>
      <span>
        {card.question} {card.tool} {card.target} {card.version ? `v${card.version}` : ''}
      </span>
      {canAct && (
        <div className="w-row wrap">
          {card.kind === 'tool_request' ? (
            admin &&
            (['once', 'run', 'deny'] as const).map((decision) => (
              <button
                type="button"
                key={decision}
                className="w-btn"
                onClick={() =>
                  run(() =>
                    client.post('/delivery/approvals/' + card.id, {
                      decision,
                      tool: card.tool,
                      target: card.target,
                      version: card.version,
                    }),
                  )
                }
              >
                {decision === 'once'
                  ? t('允许一次', 'Allow once')
                  : decision === 'run'
                    ? t('本次执行允许', 'Allow for run')
                    : t('拒绝', 'Deny')}
              </button>
            ))
          ) : card.kind === 'approval' || card.kind === 'handoff' ? (
            [true, false].map((accept) => (
              <button
                key={String(accept)}
                type="button"
                className="w-btn"
                onClick={() => run(() => client.post(`/records/${card.id}/resolve`, { accept }))}
              >
                {accept ? t('接受', 'Accept') : t('拒绝', 'Decline')}
              </button>
            ))
          ) : (
            <>
              <input
                className="w-grow"
                placeholder={t('正式答复', 'Formal answer')}
                value={answer}
                onChange={(e) => setAnswer(e.target.value)}
              />
              <button
                type="button"
                className="w-btn"
                disabled={!answer.trim()}
                onClick={() => run(() => client.post(`/records/${card.id}/resolve`, { answer }))}
              >
                {t('提交答复', 'Submit answer')}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}
export default { id: 'chat', order: 5, label: ['消息', 'Messages'], Component: Panel } satisfies BotPanel
