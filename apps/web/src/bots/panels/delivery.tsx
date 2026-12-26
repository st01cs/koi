import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import type { DeliveryView } from '../../../../../packages/operations/delivery.ts'
import type { Issue, RecordItem, Run } from '../../../../../packages/sdk/index.ts'
import { Notice, useAction } from '../../ui.tsx'
import { CheckHistory } from '../CheckHistory.tsx'
import type { BotPanel, BotPanelProps } from '../panel.ts'
import { canReview } from '../review.ts'

type Post = (path: string, body: object) => void
type Controls = Pick<BotPanelProps, 'actor' | 'admin' | 't'> & { post: Post; busy: boolean }
function Task({
  record,
  actor,
  admin,
  t,
  post,
  busy,
  revision,
  botSubmission,
}: Controls & { record: RecordItem; revision: number; botSubmission: boolean }) {
  const { id, kind, data: d } = record
  const [comment, setComment] = useState('')
  const [bindingId, setBinding] = useState('')
  const [agentId, setAgent] = useState('')
  const title = {
    delivery_intent: t('安排', 'Intent'),
    submission: t('交付', 'Submission'),
    checkpoint: t('检查点', 'Checkpoint'),
    guidance: t('指导', 'Guidance'),
    tool_request: t('工具权限', 'Tool access'),
    reconciliation: t('合并', 'Reconciliation'),
    review: t('评审', 'Review'),
  }[kind]
  const reviewable =
    kind === 'submission' &&
    d.status === 'open' &&
    (!botSubmission || d.revision === revision) &&
    canReview(actor, record)
  const switchable = admin && kind === 'checkpoint' && !!d.portable && !d.switch
  const evidence = [
    ...(Array.isArray(d.artifacts) ? d.artifacts : []),
    ...(Array.isArray(d.evidence) ? d.evidence : []),
  ]
  return (
    <section className="b-note w-stack" data-testid={`delivery-${kind}-${id}`}>
      <div className="w-row wrap">
        <strong>
          {title} {d.version ? `v${d.version}` : ''}
        </strong>
        <span>{String(d.status ?? d.intent ?? d.decision ?? '')}</span>
        <small>{new Date(record.createdAt).toLocaleString()}</small>
      </div>
      <div>
        {String(d.message ?? d.summary ?? d.comment ?? d.reason ?? '')}{' '}
        {d.notBefore ? new Date(String(d.notBefore)).toLocaleString() : null}
      </div>
      {evidence.length > 0 && (
        <div>
          {t('证据', 'Evidence')} · {evidence.join(', ')}
        </div>
      )}
      {kind === 'tool_request' && (
        <>
          <strong>
            {String(d.tool)} · {String(d.target)}
          </strong>
          <span>
            {t('风险', 'Risk')} · {String(d.risk)} · {t('到期', 'Expires')}{' '}
            {new Date(String(d.expiresAt)).toLocaleString()}
          </span>
          <small>
            Agent {String(d.agentId)} · Runner {String(d.runnerId)} · Run {String(d.runId)}
          </small>
          {admin && d.toId === actor.id && (
            <div className="w-row wrap">
              {(d.status === 'open'
                ? [
                    ['once', t('仅一次', 'Once')],
                    ['run', t('本次执行', 'This run')],
                    ['deny', t('拒绝', 'Deny')],
                  ]
                : d.status === 'approved'
                  ? [['revoke', t('撤销', 'Revoke')]]
                  : []
              ).map(([decision, label]) => (
                <button
                  type="button"
                  className="w-btn"
                  disabled={busy}
                  data-testid={`delivery-${decision}-${id}`}
                  key={decision}
                  onClick={() =>
                    post(`/delivery/approvals/${id}`, { version: d.version, tool: d.tool, target: d.target, decision })
                  }
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </>
      )}
      {kind === 'checkpoint' && !!d.portable && (
        <details>
          <summary>{t('基线和文件', 'Baseline and files')}</summary>
          <pre style={{ whiteSpace: 'pre-wrap' }}>
            {JSON.stringify({ portable: d.portable, files: d.files, switch: d.switch }, null, 2)}
          </pre>
        </details>
      )}
      {kind === 'submission' && (
        <CheckHistory submission={record} stale={d.revision !== revision || d.status === 'superseded'} />
      )}
      {kind === 'submission' &&
        Array.isArray(d.criteria) &&
        d.criteria.map((c) => (
          <span key={c.index}>
            {c.criterion} · {c.result}
          </span>
        ))}
      {(reviewable || switchable) && (
        <input
          aria-label={t('说明', 'Comment')}
          placeholder={
            reviewable && botSubmission
              ? t('请求修改时，请说明具体要求', 'Describe the changes you need')
              : t('说明', 'Comment')
          }
          value={comment}
          onChange={(e) => setComment(e.target.value)}
        />
      )}
      {reviewable && (
        <div className="w-row wrap">
          {(['changes', 'approve'] as const).map((decision) => (
            <button
              type="button"
              className="w-btn"
              disabled={busy || (botSubmission && decision === 'changes' && !comment.trim())}
              data-testid={`delivery-${decision}-${id}`}
              key={decision}
              onClick={() => post(`/submissions/${id}/review`, { decision, comment: comment.trim() || undefined })}
            >
              {decision === 'approve' ? t('批准评审', 'Approve review') : t('要求修改', 'Request changes')}
            </button>
          ))}
          <small>{t('批准评审不会自动验证标准。', 'Review approval does not verify criteria.')}</small>
        </div>
      )}
      {switchable && (
        <div className="w-row wrap">
          <input
            placeholder="Agent ID"
            aria-label="Agent ID"
            value={agentId}
            onChange={(e) => setAgent(e.target.value)}
          />
          <input
            placeholder={t('绑定 ID', 'Binding ID')}
            aria-label={t('绑定 ID', 'Binding ID')}
            value={bindingId}
            onChange={(e) => setBinding(e.target.value)}
          />
          <button
            type="button"
            className="w-btn"
            disabled={busy || !comment.trim() || !agentId || !bindingId}
            onClick={() => post(`/delivery/checkpoints/${id}/switch`, { agentId, bindingId, reason: comment })}
          >
            {t('批准切换目标', 'Approve switch target')}
          </button>
        </div>
      )}
    </section>
  )
}
function Execution({
  run,
  admin,
  t,
  post,
  busy,
  workspace,
  projectId,
}: Controls & { run: Run; workspace: string | undefined; projectId: string | undefined }) {
  const [message, setMessage] = useState('')
  const [delivery, setDelivery] = useState('live')
  const [scope, setScope] = useState('run')
  const d = run.data ?? {}
  const scopes: Record<string, unknown> = {
    run: run.id,
    activity: d.activityId,
    agent: d.agentId,
    binding: d.bindingId,
    device: d.runnerId,
    bot: run.actorId,
    project: projectId,
    workspace,
  }
  const live = run.status === 'running' && Date.parse(run.leaseUntil) > Date.now()
  return (
    <div className="w-stack b-note">
      <div className="w-row wrap">
        <strong>
          {d.primaryId ? t('辅助', 'Helper') : t('主执行', 'Primary')} ·{' '}
          {live || run.status !== 'running' ? run.status : t('租约已到期', 'Lease expired')}
        </strong>{' '}
        {String(d.engine ?? '')} {String(d.model ?? '')} · v{String(d.configVersion ?? '?')}
      </div>
      <details>
        <summary>
          {t('执行清单', 'Execution snapshot')} · {run.id.slice(-8)}
        </summary>
        <pre style={{ whiteSpace: 'pre-wrap' }}>
          {JSON.stringify(
            {
              runId: run.id,
              revision: run.revision,
              leaseUntil: run.leaseUntil,
              agentId: d.agentId,
              runnerId: d.runnerId,
              bindingId: d.bindingId,
              home: d.home,
              checkpointId: d.checkpointId,
            },
            null,
            2,
          )}
        </pre>
      </details>
      {run.status === 'canceled' && (
        <span>{t('平台已撤权，设备停止尚未确认。', 'Platform access revoked. Device stop unconfirmed.')}</span>
      )}
      {(live || run.status === 'suspended') && (
        <>
          <input
            data-testid={`delivery-message-${run.id}`}
            aria-label={t('指导或停止理由', 'Guidance or stop reason')}
            placeholder={t('指导或停止理由', 'Guidance or stop reason')}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
          {live && (
            <div className="w-row wrap">
              <select
                aria-label={t('投递模式', 'Delivery mode')}
                value={delivery}
                onChange={(e) => setDelivery(e.target.value)}
              >
                <option value="live">{t('实时', 'Live')}</option>
                <option value="checkpoint">{t('下一检查点', 'Next checkpoint')}</option>
              </select>
              <button
                type="button"
                className="w-btn"
                disabled={busy || !message.trim()}
                data-testid={`delivery-guide-${run.id}`}
                onClick={() => post(`/runs/${run.id}/guide`, { message, delivery })}
              >
                {t('发送指导', 'Send guidance')}
              </button>
            </div>
          )}
          {admin && (
            <div className="w-row wrap">
              <select aria-label={t('停止范围', 'Stop scope')} value={scope} onChange={(e) => setScope(e.target.value)}>
                {Object.entries(scopes)
                  .filter(([, id]) => !!id)
                  .map(([s]) => (
                    <option key={s}>{s}</option>
                  ))}
              </select>
              <button
                type="button"
                className="w-btn danger"
                disabled={busy || !message.trim()}
                data-testid={`delivery-stop-${run.id}`}
                onClick={() => {
                  if (confirm(`${t('停止此范围', 'Stop scope')} ${scope} · ${scopes[scope]}?`))
                    post('/delivery/control', { scope, targetId: scopes[scope], reason: message, action: 'stop' })
                }}
              >
                {t('撤销执行权', 'Revoke execution')}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
function Delivery({ client, project, bot, actor, actors, t, admin, refresh, openIssue }: BotPanelProps) {
  const root = `/bots/${bot.id}/delivery`
  const path = project ? `${root}?projectId=${project.id}` : root
  const query = useQuery({
    queryKey: [client.workspace, actor.id, path],
    queryFn: () => client.v2<DeliveryView>('GET', path),
    retry: false,
  })
  const action = useAction()
  const [ref, setRef] = useState('')
  const [intent, setIntent] = useState('request')
  const [time, setTime] = useState('')
  const [reason, setReason] = useState('')
  if (query.isError) return <Notice error={query.error} retry={() => query.refetch()} />
  if (!query.data) return <p role="status">{t('加载交付…', 'Loading delivery…')}</p>
  const { issues, runs, records, stops } = query.data
  const post: Post = (url, body) =>
    action.run(async () => {
      await client.v2('POST', url, body)
      await query.refetch()
      refresh()
    })
  const bots = new Set(actors.filter((a) => a.type === 'bot').map((a) => a.id))
  const controls = { actor, admin, t, post, busy: action.busy }
  return (
    <div className="w-stack" data-testid="delivery-panel" style={{ overflowWrap: 'anywhere' }}>
      <div className="w-row wrap">
        <h3>{t('工作与交付', 'Work and delivery')}</h3>
        <button type="button" className="w-btn" onClick={() => query.refetch()}>
          {t('刷新', 'Refresh')}
        </button>
      </div>
      <Notice error={action.error} />
      {admin && (
        <form
          className="w-stack"
          onSubmit={(e) => {
            e.preventDefault()
            void action.run(async () => {
              const issue = await client.get<Issue>('/issues/' + encodeURIComponent(ref.trim()))
              if (project && issue.projectId !== project.id)
                throw Error(t('请切换到工作项所属项目', 'Select the project that owns this issue'))
              if (
                issue.assigneeId &&
                issue.assigneeId !== bot.id &&
                !confirm(t('更换负责人会撤销现有执行，确认？', 'Reassign and cancel active runs?'))
              )
                return
              await client.v2('POST', root + '/' + issue.id, {
                intent,
                version: issue.version,
                notBefore: intent === 'schedule' ? new Date(time).toISOString() : undefined,
              })
              await query.refetch()
              refresh()
            })
          }}
        >
          <div className="w-row wrap">
            <input
              required
              data-testid="delivery-ref"
              aria-label={t('工作项编号', 'Issue key')}
              placeholder={t('工作项编号', 'Issue key')}
              value={ref}
              onChange={(e) => setRef(e.target.value)}
            />
            <select
              data-testid="delivery-intent"
              aria-label={t('开工意图', 'Start intent')}
              value={intent}
              onChange={(e) => setIntent(e.target.value)}
            >
              <option value="assign">{t('仅分配', 'Assign only')}</option>
              <option value="request">{t('分配并请求开始', 'Assign and request start')}</option>
              <option value="schedule">{t('安排执行', 'Schedule')}</option>
            </select>
            {intent === 'schedule' && (
              <input
                required
                type="datetime-local"
                aria-label={t('最早开始', 'Not before')}
                value={time}
                onChange={(e) => setTime(e.target.value)}
              />
            )}
            <button type="submit" className="w-btn primary" disabled={action.busy} data-testid="delivery-assign">
              {t('确认', 'Confirm')}
            </button>
          </div>
          <small>
            {t(
              '请求不代表已开工。工作项就绪后，可在「Agent」中选择「手动执行一次」，授权 Bot 接受并执行。',
              'Requests do not start a run. For a ready issue, use Agent → Run once to authorize the Bot to accept and run it.',
            )}
          </small>
        </form>
      )}
      {stops.length > 0 && (
        <input
          aria-label={t('恢复理由', 'Resume reason')}
          placeholder={t('恢复理由，不会恢复旧租约', 'Resume reason. Old leases stay revoked.')}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      )}
      {stops.map((s) => (
        <div className="w-row wrap" key={s.scope + s.targetId}>
          {s.scope} · {s.targetId}
          <button
            type="button"
            className="w-btn"
            disabled={!reason.trim() || action.busy}
            onClick={() => post('/delivery/control', { ...s, action: 'resume', reason })}
          >
            {t('允许新执行', 'Allow new runs')}
          </button>
        </div>
      ))}
      {!issues.length && <p>{t('暂无已分配工作。', 'No assigned work yet.')}</p>}
      {issues.map((i) => (
        <section key={i.id} className="w-stack">
          <div className="w-row wrap">
            <button type="button" className="w-btn flat" onClick={() => openIssue(i.id)}>
              {i.key}
            </button>
            <strong>{i.title}</strong> {i.assignment} · r{i.revision}
          </div>
          {runs
            .filter((r) => r.issueId === i.id)
            .map((r) => (
              <Execution key={r.id} run={r} workspace={client.workspace} projectId={project?.id} {...controls} />
            ))}
          {records
            .filter((r) => r.issueId === i.id)
            .map((r) => (
              <Task key={r.id} record={r} revision={i.revision} botSubmission={bots.has(r.actorId)} {...controls} />
            ))}
        </section>
      ))}
    </div>
  )
}
export default { id: 'delivery', order: 4, label: ['交付', 'Delivery'], Component: Delivery } satisfies BotPanel
