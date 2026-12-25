import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Issue, RecordItem } from '../../../../packages/contracts/index.ts'
import {
  Badge,
  fields,
  IssueLink,
  IssueSelect,
  Results,
  split,
  str,
  strings,
  Tabs,
  text,
  useOps,
  useRows,
} from './shared.tsx'

export function Inbox() {
  const { t, writable, pending, client } = useOps()
  return (
    <Tabs
      tabs={{
        pending: { label: t('待处理', 'Pending'), content: client.version === 'v2' ? pending : <Requests /> },
        notifications: { label: t('通知', 'Notifications'), content: <Notifications /> },
        history: { label: t('处理历史', 'History'), content: <Requests history /> },
        ...(writable ? { permission: { label: t('申请权限', 'Request access'), content: <Permission /> } } : {}),
      }}
    />
  )
}
function Permission() {
  const { t, save, actors, actor } = useOps()
  return (
    <form
      className="o-stack o-card"
      onSubmit={async (e) => {
        const form = e.currentTarget,
          f = fields(e),
          toId = text(f, 'toId')
        if (
          await save(`/issues/${text(f, 'issueId')}/approvals`, {
            permission: 'waive',
            reason: text(f, 'reason'),
            minutes: Number(text(f, 'minutes')),
            ...(toId && { toId }),
          })
        )
          form.reset()
      }}
    >
      <h2>{t('临时豁免验收标准', 'Temporary permission to waive acceptance criteria')}</h2>
      <IssueSelect />
      <label>
        {t('审批人', 'Approver')}
        <select name="toId">
          <option value="">{t('任意其他管理员', 'Any other admin')}</option>
          {actors
            .filter((a) => a.id !== actor.id && a.role === 'admin' && a.status === 'active')
            .map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
        </select>
      </label>
      <label>
        {t('时长（分钟）', 'Duration in minutes')}
        <input type="number" name="minutes" defaultValue="30" min="1" max="1440" required />
      </label>
      <label>
        {t('申请原因', 'Reason')}
        <textarea name="reason" required />
      </label>
      <button type="submit" className="o-primary">
        {t('提交申请', 'Request permission')}
      </button>
    </form>
  )
}
function Notifications() {
  const { date, t, save, writable } = useOps()
  const [unread, setUnread] = useState(false)
  const notifications = useRows<RecordItem>('/inbox', true)
  const items = notifications.items.filter((n) => !unread || !n.data.read)
  return (
    <>
      <div className="o-row">
        <label>
          <input type="checkbox" checked={unread} onChange={(e) => setUnread(e.target.checked)} />
          {t('仅未读', 'Unread only')}
        </label>
        <span>{t('已读不代表已处理', 'Reading does not resolve a request.')}</span>
      </div>
      <Results query={notifications} empty={!items.length}>
        {items.map((n) => (
          <div className="o-line o-row" key={n.id}>
            {!n.data.read && <Badge value="open" label={t('未读', 'Unread')} />}
            {str(n.data.title)}
            {n.issueId && <IssueLink id={n.issueId} />}
            <span className="o-grow" />
            {date(n.createdAt)}
            {writable && (
              <button type="button" onClick={() => void save(`/inbox/${n.id}/read`, { read: !n.data.read })}>
                {n.data.read ? t('标为未读', 'Mark unread') : t('标为已读', 'Mark read')}
              </button>
            )}
          </div>
        ))}
      </Results>
    </>
  )
}
function Requests({ history = false }: { history?: boolean }) {
  const { t, actor, admin } = useOps()
  const [filter, setFilter] = useState('')
  const sources = [
    useRows<RecordItem>('/records?kind=decision', true),
    useRows<RecordItem>('/records?kind=blocker', true),
    useRows<RecordItem>('/records?kind=handoff', true),
    useRows<RecordItem>('/records?kind=approval', true),
    useRows<RecordItem>('/records?kind=submission', true),
    useRows<RecordItem>('/records?kind=review', false, history),
    useRows<RecordItem>('/records?kind=verification', false, history),
  ] as const
  const names: Record<string, string> = {
    decision: t('决策', 'Decision'),
    blocker: t('求助', 'Blocker'),
    handoff: t('交接', 'Handoff'),
    approval: t('临时权限', 'Access'),
    submission: t('交付评审', 'Submission'),
    review: t('评审结论', 'Review'),
    verification: t('验证', 'Verification'),
  }
  const items = sources
    .flatMap((q) => q.items)
    .filter((r) => {
      if (filter && filter !== r.kind) return false
      if (history) return r.data.status !== 'open'
      const target = r.data.toId || r.data.reviewerId
      return r.data.status === 'open' && (!target || target === actor.id || admin || r.actorId === actor.id)
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const query = sources.find((s) => s.error) ?? sources.find((s) => s.isLoading) ?? sources[0]
  return (
    <>
      <div className="o-row">
        <select aria-label={t('请求类型', 'Request type')} value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="">{t('全部类型', 'All types')}</option>
          {Object.entries(names)
            .filter(([k]) => history || !['review', 'verification'].includes(k))
            .map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
        </select>
        <span>{items.length}</span>
      </div>
      <Results query={query} empty={!items.length}>
        {items.map((r) => (
          <Request key={r.id} record={r} title={names[r.kind] ?? r.kind} />
        ))}
      </Results>
    </>
  )
}
function Request({ record: r, title }: { record: RecordItem; title: string }) {
  const { t, date, who, save, admin, writable, actor, issues } = useOps()
  const d = r.data,
    open = d.status === 'open',
    approval = r.kind === 'approval',
    handoff = r.kind === 'handoff',
    submission = r.kind === 'submission'
  const to = str(d.toId) || str(d.reviewerId)
  const assigned = issues.find((i) => i.id === r.issueId)?.assigneeId === actor.id
  const recipient = to ? to === actor.id : admin || submission || assigned || r.actorId === actor.id
  const allowed =
    writable && recipient && (!approval || admin) && (!(approval || handoff || submission) || actor.id !== r.actorId)
  function respond(accept: boolean, answer: string) {
    if (
      approval &&
      accept &&
      !confirm(
        `${who(r.actorId)} · ${r.issueId}\n${d.permission} · ${d.minutes} min\n${t('批准此临时权限？', 'Grant this temporary permission?')}`,
      )
    )
      return
    void save(`/records/${r.id}/resolve`, { accept, ...(answer && { answer }) })
  }
  return (
    <article className="o-card o-stack" data-testid={`request-${r.id}`}>
      <div className="o-row">
        <strong>{title}</strong>
        <Badge value={str(d.status) || str(d.result) || str(d.decision)} />
        {r.issueId && <IssueLink id={r.issueId} />}
        <span className="o-grow" />
        {who(r.actorId)}
        {to && ` → ${who(to)}`} · {date(r.createdAt)}
      </div>
      <div className="o-copy">
        {[
          d.question,
          d.reason,
          d.summary,
          d.remaining,
          d.limitations,
          d.criterion,
          d.answer,
          d.comment,
          ...strings(d.options),
        ]
          .map(str)
          .filter(Boolean)
          .join('\n')}
      </div>
      {approval && (
        <div>
          {str(d.permission)} · {Number(d.minutes)} min{' '}
          {str(d.expiresAt) && ` · ${t('到期', 'Expires')} ${date(str(d.expiresAt))}`}
        </div>
      )}
      {d.revision != null && (
        <p>
          {t('修订', 'Revision')} {String(d.revision)} {str(d.submissionId)} {submission && `v${d.version} · ${r.id}`}
        </p>
      )}
      {str(d.resolvedBy) && (
        <p>
          {t('处理人', 'Resolved by')} {who(str(d.resolvedBy))} · {date(r.updatedAt)}
        </p>
      )}
      {submission && d.status === 'approved' && !d.verified && allowed && (
        <details>
          <summary>{t('继续验证验收标准', 'Continue verification')}</summary>
          <Review record={r} />
        </details>
      )}
      {Array.from(new Set([...strings(d.artifacts), ...strings(d.evidence)]), (s) => (
        <code key={s}>{s}</code>
      ))}
      {open &&
        allowed &&
        (submission ? (
          <Review record={r} />
        ) : (
          <form
            className="o-form"
            onSubmit={(e) => {
              const f = fields(e)
              const button = (e.nativeEvent as SubmitEvent).submitter
              if (button) respond(button.getAttribute('value') === 'accept', text(f, 'answer'))
            }}
          >
            <label>
              {t('答复', 'Response')}
              <textarea data-testid={`answer-${r.id}`} name="answer" required={r.kind === 'decision'} />
            </label>
            <button type="submit" className="o-primary" value="accept" data-testid={`approve-${r.id}`}>
              {approval ? t('批准', 'Approve') : handoff ? t('接受交接', 'Accept') : t('答复并解决', 'Resolve')}
            </button>
            {(handoff || approval) && (
              <button type="submit" value="decline" data-testid={`reject-${r.id}`}>
                {t('拒绝', 'Decline')}
              </button>
            )}
          </form>
        ))}
      {!open && approval && admin && str(d.expiresAt) && Date.parse(str(d.expiresAt)) > Date.now() && !d.revokedAt && (
        <button
          type="button"
          onClick={() => {
            if (confirm(t('撤销授权？', 'Revoke this grant?'))) void save(`/records/${r.id}/revoke`, {})
          }}
        >
          {t('撤销授权', 'Revoke')}
        </button>
      )}
    </article>
  )
}
function Review({ record: r }: { record: RecordItem }) {
  const { client, save, t, issues, actors } = useOps()
  const needsFeedback = client.version === 'v2' && actors.some((a) => a.id === r.actorId && a.type === 'bot')
  const [feedback, setFeedback] = useState('')
  const loaded = issues.find((i) => i.id === r.issueId)
  const issue = useQuery({
    queryKey: ['issue', r.issueId],
    enabled: !loaded,
    queryFn: () => client.get<Issue>(`/issues/${r.issueId}`),
  })
  const current = loaded ?? issue.data
  const criteria = current?.criteria ?? []
  const stale = current && current.revision !== r.data.revision
  const open = r.data.status === 'open'
  const checks = Array.isArray(r.data.criteria) ? r.data.criteria : []
  return (
    <Results query={issue} empty={false}>
      {stale && (
        <p className="o-alert">{t('工作说明已变更，请重新提交', 'The issue changed. Request a new submission.')}</p>
      )}
      {!stale && current && (
        <form
          className="o-stack"
          key={r.id}
          onSubmit={(e) => {
            const f = fields(e),
              decision = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value')
            if (!decision) return
            const verification = criteria.map((_, i) => {
              const reason = text(f, `reason${i}`)
              return {
                index: i,
                result: text(f, `result${i}`),
                evidence: split(text(f, `evidence${i}`)),
                ...(reason && { reason }),
              }
            })
            if (decision === 'verify') {
              const index = Number((e.nativeEvent as SubmitEvent).submitter?.dataset.index)
              void save(`/submissions/${r.id}/verify`, verification[index])
              return
            }
            const comment = text(f, 'comment')
            if (needsFeedback && decision === 'changes' && !comment) return
            void save(`/submissions/${r.id}/review`, {
              decision,
              ...(comment && { comment }),
              verification: verification.filter((v) => v.result !== (checks[v.index]?.result ?? 'pending')),
            })
          }}
        >
          {Array.from(criteria.entries(), ([i, criterion]) => (
            <div className="o-line" key={`${i}:${criterion}`}>
              <strong>
                {i + 1}. {criterion}
              </strong>
              <div className="o-form">
                <label>
                  {t('验证结果', 'Result')}
                  <select name={`result${i}`} defaultValue={checks[i]?.result ?? 'pending'}>
                    <option value="pending">{t('待验证', 'Pending')}</option>
                    <option value="passed">{t('通过', 'Passed')}</option>
                    <option value="failed">{t('失败', 'Failed')}</option>
                    <option value="waived">{t('豁免', 'Waived')}</option>
                  </select>
                </label>
                <label>
                  {t('证据，逗号分隔', 'Evidence, comma-separated')}
                  <input
                    name={`evidence${i}`}
                    defaultValue={[...strings(r.data.evidence), ...strings(r.data.artifacts)].join(', ')}
                  />
                </label>
                <label>
                  {t('原因', 'Reason')}
                  <input name={`reason${i}`} />
                </label>
                <button type="submit" data-index={i} value="verify">
                  {t('记录验证', 'Save verification')}
                </button>
              </div>
            </div>
          ))}
          {open && (
            <>
              <label>
                {needsFeedback
                  ? t('评审意见（请求修改时必填）', 'Review comment (required for changes)')
                  : t('评审意见', 'Review comment')}
                <textarea name="comment" data-testid={`answer-${r.id}`} onChange={(e) => setFeedback(e.target.value)} />
              </label>
              <div className="o-row">
                <button type="submit" className="o-primary" data-testid={`approve-${r.id}`} value="approve">
                  {t('批准交付', 'Approve submission')}
                </button>
                <button
                  type="submit"
                  data-testid={`reject-${r.id}`}
                  value="changes"
                  disabled={needsFeedback && !feedback.trim()}
                >
                  {t('请求修改', 'Request changes')}
                </button>
              </div>
            </>
          )}
        </form>
      )}
    </Results>
  )
}
