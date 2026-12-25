import { ReportVersions } from '../content/ReportVersions.tsx'
import { Content } from '../content/Content.tsx'
import { idempotencyKey } from '../idempotency.ts'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, ChevronRight, Send } from 'lucide-react'
import { useRef, useState } from 'react'
import type { Chat, ChatFeed } from '../../../../packages/operations/chat.ts'
import type { Page, Project } from '../../../../packages/sdk/index.ts'
import { actorLabel, Notice, type Scope, useAction, useText } from '../ui.tsx'

type Props = Pick<Scope, 'actor' | 'actors' | 'client' | 'go' | 'refresh'> & { projects: Project[] }
export default function Messages(props: Props) {
  const { client, actor, actors, projects, go } = props
  const t = useText(),
    action = useAction()
  const [selected, select] = useState(() => new URLSearchParams(globalThis.location?.hash.slice(1)).get('room') ?? '')
  const rooms = useQuery({
    queryKey: [client.workspace, actor.id, '/conversations'],
    queryFn: () => client.get<Page<Chat>>('/conversations'),
    staleTime: 0,
    gcTime: 0,
  })
  const list = rooms.isSuccess ? rooms.data.items : []
  const current = list.find((room) => room.id === selected)
  const members = actors.filter((a) => a.status === 'active' && a.role !== 'none' && a.id !== actor.id)
  const name = (id: string) => {
    const member = actors.find((a) => a.id === id)
    return member ? actorLabel(member) : id.slice(0, 8)
  }
  const peers = (room: Chat) =>
    room.participantIds
      .filter((id) => id !== actor.id)
      .map(name)
      .join(', ')
  return (
    <section className="b-center" data-testid="messages">
      <div className="b-wrap w-stack">
        <div className="w-row wrap">
          <h1 className="w-grow">{t('消息', 'Messages')}</h1>
          <button
            type="button"
            className="w-btn"
            data-testid="messages-bots"
            onClick={() => go({ view: 'bots', bot: '', botTab: '' })}
          >
            {t('询问 Bot', 'Ask a Bot')}
            <ChevronRight size={14} />
          </button>
        </div>
        <Notice error={rooms.error} retry={rooms.refetch} />
        {rooms.isPending && <p role="status">…</p>}
        {rooms.isSuccess && (
          <div className="e-messages" data-selected={!!current}>
            <div className="w-stack e-rooms">
              {actor.role !== 'viewer' && !!members.length && (
                <form
                  className="w-row"
                  onSubmit={(e) => {
                    e.preventDefault()
                    const id = new FormData(e.currentTarget).get('member')
                    void action.run(async () => {
                      const room = await client.post<{ id: string }>('/conversations', { participantIds: [id] })
                      await rooms.refetch()
                      select(room.id)
                    })
                  }}
                >
                  <select
                    className="w-grow"
                    data-testid="messages-member"
                    name="member"
                    required
                    defaultValue=""
                    aria-label={t('选择成员', 'Choose a member')}
                  >
                    <option value="">{t('选择成员', 'Choose a member')}</option>
                    {members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {actorLabel(m)}
                      </option>
                    ))}
                  </select>
                  <button type="submit" className="w-btn primary" disabled={action.busy} data-testid="messages-open">
                    {t('私聊', 'Chat')}
                  </button>
                </form>
              )}
              <Notice error={action.error} />
              {!list.length && <p className="w-small">{t('暂无会话。', 'No conversations yet.')}</p>}
              {list.map((room) => (
                <button
                  type="button"
                  className="e-row"
                  key={room.id}
                  aria-pressed={room.id === selected}
                  data-testid={`messages-room-${room.id}`}
                  onClick={() => select(room.id)}
                >
                  <span className="w-grow w-stack">
                    <strong>{room.topic || peers(room)}</strong>
                    <small>
                      {[
                        room.temporary && t('临时', 'Temporary'),
                        projects.find((p) => p.id === room.projectId)?.key,
                        room.topic && peers(room),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </small>
                  </span>
                  {room.unread && <span className="e-kind">{t('未读', 'Unread')}</span>}
                </button>
              ))}
            </div>
            {current && (
              <div className="w-stack">
                <div className="w-row">
                  <button
                    type="button"
                    className="w-icon"
                    aria-label={t('返回会话', 'Back to conversations')}
                    data-testid="messages-back"
                    onClick={() => select('')}
                  >
                    <ArrowLeft size={17} />
                  </button>
                  <strong>{current.topic || peers(current)}</strong>
                </div>
                <Conversation {...props} key={current.id} room={current} name={name} />
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  )
}

function Conversation({
  client,
  actor,
  refresh,
  go,
  room,
  actors,
  projects,
  name,
}: Props & { room: Chat; name: (id: string) => string }) {
  const t = useText(),
    action = useAction()
  const composer = useRef<HTMLTextAreaElement>(null)
  const [text, setText] = useState('')
  const [replyId, setReplyId] = useState('')
  const attempt = useRef<{ text: string; key: string } | null>(null)
  const path = `/conversations/${room.id}`
  const feed = useQuery({
    queryKey: [client.workspace, actor.id, path],
    refetchInterval: (q) => (q.state.data?.items.some((m) => m.content?.sections || m.contentDeferred) ? 5000 : false),
    staleTime: 0,
    gcTime: 0,
    queryFn: async () => {
      const messages = new Map<string, ChatFeed['items'][number]>()
      let cursor = 0
      for (;;) {
        const page = await client.get<ChatFeed>(`${path}/messages?after=${cursor}`)
        for (const m of page.items) messages.set(m.id, m)
        cursor = page.cursor
        if (!page.more) return { cursor, items: [...messages.values()].sort((a, b) => a.position - b.position) }
      }
    },
  })
  if (feed.error) return <Notice error={feed.error} retry={feed.refetch} />
  if (!feed.data) return <p role="status">…</p>
  const { items, cursor } = feed.data
  const reply = items.find((m) => m.id === replyId && m.state === 'complete' && !m.resolved)
  return (
    <>
      <div data-testid="messages-feed" className="w-stack">
        {items.map((m) => (
          <article key={m.id} data-message-id={m.id} tabIndex={-1}>
            <small>
              {name(m.actorId)} · {m.state}
            </small>
            <Content
              content={m.content}
              client={client}
              deferred={m.contentDeferred}
              link={{ id: m.id, room: room.id, space: client.workspace, project: room.projectId }}
              issueIds={m.issueIds}
              participants={actors}
              projects={projects}
              open={(id) => go({ view: 'board', issue: id, project: room.projectId ?? '' })}
              follow={
                actor.role !== 'viewer'
                  ? (prompt) => {
                      setReplyId(m.replyTo ?? (m.resolved ? '' : m.id))
                      setText((previous) => [previous, prompt].filter(Boolean).join('\n'))
                      requestAnimationFrame(() => composer.current?.focus())
                    }
                  : undefined
              }
            >
              <p>{m.text}</p>
            </Content>
            <ReportVersions message={m} items={items} />
            {m.card && (
              <button
                type="button"
                className="w-btn"
                onClick={() => go({ view: 'inbox', project: room.projectId ?? '' })}
              >
                {m.card.kind} · {m.card.status} · {t('查看收件箱', 'View inbox')}
              </button>
            )}
          </article>
        ))}
      </div>
      {actor.role !== 'viewer' && (
        <form
          className="w-stack"
          onSubmit={(e) => {
            e.preventDefault()
            void action.run(async () => {
              const body = { text, replyTo: reply?.id }
              const input = JSON.stringify(body)
              if (attempt.current?.text !== input) attempt.current = { text: input, key: idempotencyKey() }
              await client.post(`${path}/messages`, body, attempt.current.key)
              setReplyId('')
              attempt.current = null
              setText('')
              refresh()
            })
          }}
        >
          {reply && (
            <button type="button" className="w-btn" onClick={() => setReplyId('')}>
              × {t('回复', 'Reply')} #{reply.position}
            </button>
          )}
          <textarea
            ref={composer}
            data-testid="messages-text"
            aria-label={t('消息内容', 'Message text')}
            maxLength={16000}
            disabled={action.busy}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <Notice error={action.error} />
          <div className="w-row">
            {room.unread && (
              <button
                type="button"
                className="w-btn"
                disabled={action.busy}
                onClick={() =>
                  action.run(async () => {
                    await client.post(`${path}/read`, { cursor })
                    refresh()
                  })
                }
              >
                {t('标为已读', 'Mark read')}
              </button>
            )}
            <span className="w-grow" />
            <button
              type="submit"
              className="w-btn primary"
              data-testid="messages-send"
              disabled={action.busy || !text.trim()}
            >
              <Send size={14} />
              {t('发送', 'Send')}
            </button>
          </div>
        </form>
      )}
    </>
  )
}
