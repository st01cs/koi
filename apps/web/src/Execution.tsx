import { Activity } from 'lucide-react'
import { useState } from 'react'
import type { Issue, RecordItem, Run } from '../../../packages/sdk/index.ts'
import { CheckHistory } from './bots/CheckHistory.tsx'
import { ActorOptions, Notice, split, useAction, useGet, useLabel, useScope, useText } from './ui.tsx'

export function Execution({ issue: i, runs, records }: { issue: Issue; runs: Run[]; records: RecordItem[] }) {
  const { actor, actors, client, refresh, loc } = useScope(),
    t = useText(),
    a = useAction(),
    label = useLabel()
  const [action, choose] = useState(''),
    [context, show] = useState(false)
  const issuePath = `/issues/${i.id}`
  const info = useGet<unknown>(client, context ? issuePath + '/context' : '')
  const run = runs.find((x) => ['running', 'suspended'].includes(x.status)),
    runPath = `/runs/${run?.id}`
  const names: Record<string, string> = {
    claim: t('认领', 'Claim'),
    accept: t('接受', 'Accept'),
    decline: t('拒绝', 'Decline'),
    release: t('释放', 'Release'),
    start: t('开工', 'Start'),
    heartbeat: t('续租', 'Heartbeat'),
    checkpoint: t('保存检查点', 'Checkpoint'),
    submit: t('提交交付', 'Submit'),
    finish: t('结束执行', 'Finish'),
    cancel: t('停止执行', 'Stop'),
    resume: t('恢复', 'Resume'),
    suspend: t('暂停', 'Suspend'),
    blockers: t('报告阻塞', 'Block'),
    decisions: t('请求决策', 'Decision'),
    handoffs: t('交接', 'Handoff'),
    approvals: t('申请豁免', 'Request waiver'),
    memory: t('保存记忆', 'Memory'),
  }
  function post(path: string, body: unknown) {
    void a.run(async () => {
      try {
        await client.post(path, body)
        choose('')
      } finally {
        refresh()
      }
    })
  }
  function button(key: string) {
    return (
      <button
        key={key}
        type="button"
        className={'w-btn ' + (action === key ? 'tinted' : '')}
        disabled={a.busy}
        data-testid={'action-' + key}
        onClick={() => {
          if (['claim', 'release', 'accept', 'decline', 'start'].includes(key))
            post(`${issuePath}/${key}`, key === 'start' ? { claim: !i.assigneeId } : {})
          else if (['heartbeat', 'resume', 'suspend'].includes(key)) post(`${runPath}/${key}`, {})
          else choose(action === key ? '' : key)
        }}
      >
        {names[key]}
      </button>
    )
  }
  const writable = client.version !== 'v2' || actor.role !== 'viewer'
  const mine = i.assigneeId === actor.id
  const controls = !i.assigneeId
    ? ['claim', 'start']
    : mine
      ? i.assignment === 'pending'
        ? ['accept', 'decline']
        : run
          ? ['release']
          : ['start', 'release']
      : []
  return (
    <section className="w-stack w-execution">
      <div className="w-row">
        <Activity size={16} />
        <h3>{t('执行与交付', 'Execution')}</h3>
        <span className="w-small">
          {run
            ? label(run.status)
            : i.assignment === 'pending'
              ? t('待接受', 'Pending')
              : i.ready
                ? t('已就绪', 'Ready')
                : t('未就绪', 'Not ready')}
        </span>
        <span className="w-grow" />
        <button type="button" className="w-btn flat" onClick={() => show(!context)}>
          {t('上下文', 'Context')}
        </button>
      </div>
      {context && (
        <>
          <Notice error={info.error} />
          <pre>{JSON.stringify(info.data, null, 2)}</pre>
        </>
      )}
      {run && (
        <div>
          {actors.find((x) => x.id === run.actorId)?.name} · {t('租约至', 'Lease until')}{' '}
          {new Date(run.leaseUntil).toLocaleString()}
        </div>
      )}
      {writable && (
        <div className="w-row wrap">
          {controls.map(button)}
          {run &&
            run.actorId === actor.id &&
            (run.status === 'running'
              ? ['heartbeat', 'checkpoint', 'memory', 'suspend', 'submit', 'finish']
              : ['resume']
            ).map(button)}
          {run && button('cancel')}
          {['blockers', 'decisions', 'handoffs', 'approvals'].map(button)}
        </div>
      )}
      {writable && action && (
        <form
          key={action}
          className="w-stack"
          onSubmit={(e) => {
            e.preventDefault()
            const fields = Object.fromEntries(new FormData(e.currentTarget)),
              summary = String(fields.summary ?? ''),
              toId = fields.toId || undefined
            if (action === 'submit')
              post(`${runPath}/submit`, {
                summary,
                revision: i.revision,
                reviewerId: toId,
                artifacts: split(String(fields.artifacts)),
                evidence: split(String(fields.evidence)),
              })
            else if (['checkpoint', 'finish', 'cancel', 'memory'].includes(action))
              post(`${runPath}/${action}`, { summary })
            else
              post(
                `${issuePath}/${action}`,
                action === 'decisions'
                  ? { question: summary, toId }
                  : action === 'handoffs'
                    ? { summary, toId }
                    : { reason: summary, toId, permission: 'waive' },
              )
          }}
        >
          <textarea required={!['cancel', 'finish'].includes(action)} name="summary" placeholder={names[action]} />
          {['handoffs', 'decisions', 'approvals', 'submit'].includes(action) && (
            <select name="toId" required={action === 'handoffs'}>
              <option value="">{action === 'submit' ? t('评审者', 'Reviewer') : t('接收人', 'Recipient')}</option>
              <ActorOptions actors={actors} />
            </select>
          )}
          {action === 'submit' && (
            <>
              <input name="artifacts" placeholder={t('成果链接，逗号分隔', 'Artifact URLs')} />
              <input name="evidence" placeholder={t('验证证据，逗号分隔', 'Evidence')} />
              <span>
                {t('确认当前修订', 'Confirm revision')} {i.revision}
              </span>
            </>
          )}
          <button type="submit" className="w-btn primary" disabled={a.busy}>
            {t('确认', 'Confirm')} · {names[action]}
          </button>
        </form>
      )}
      <Notice error={a.error} />
      {records
        .filter((r) => !['comment', 'attachment', 'notification'].includes(r.kind))
        .map((r) => (
          <details
            key={r.id}
            data-testid={`record-${r.id}`}
            open={client.version === 'v2' && loc.record === r.id ? true : undefined}
          >
            <summary>
              {r.kind} · {String(r.data.status ?? '')}{' '}
              {String(r.data.summary ?? r.data.reason ?? r.data.question ?? '').slice(0, 100)}
            </summary>
            {r.kind === 'submission' && (
              <CheckHistory submission={r} stale={r.data.revision !== i.revision || r.data.status === 'superseded'} />
            )}
            <pre>{JSON.stringify(r.data, null, 2)}</pre>
            {writable &&
              r.data.status === 'open' &&
              ['decision', 'blocker', 'handoff', 'approval', 'submission'].includes(r.kind) && (
                <form
                  className="w-stack"
                  onSubmit={(e) => {
                    e.preventDefault()
                    const fields = new FormData(e.currentTarget)
                    const answer = String(fields.get('answer'))
                    const accept = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'yes'
                    if (r.kind === 'submission')
                      post(`/submissions/${r.id}/review`, {
                        decision: accept ? 'approve' : 'changes',
                        comment: answer,
                        verification: r.data.codeDigest
                          ? []
                          : i.criteria.map((_, index) => ({
                              index,
                              result: fields.get('v' + index),
                              evidence: answer ? [answer] : [],
                            })),
                      })
                    else post(`/records/${r.id}/resolve`, { answer, accept })
                  }}
                >
                  {r.kind === 'submission' &&
                    !r.data.codeDigest &&
                    i.criteria.map((x, index) => (
                      <label key={x}>
                        {x}
                        <select name={'v' + index}>
                          <option value="pending">{t('待验证', 'Pending')}</option>
                          <option value="passed">{t('通过', 'Passed')}</option>
                          <option value="failed">{t('失败', 'Failed')}</option>
                        </select>
                      </label>
                    ))}
                  <textarea name="answer" placeholder={t('回复或证据', 'Response or evidence')} />
                  <div className="w-row">
                    <button type="submit" className="w-btn" value="yes" disabled={a.busy}>
                      {t('确认', 'Confirm')}
                    </button>
                    {['submission', 'handoff', 'approval'].includes(r.kind) && (
                      <button type="submit" className="w-btn" value="no" disabled={a.busy}>
                        {r.kind === 'submission' ? t('请求修改', 'Request changes') : t('拒绝', 'Decline')}
                      </button>
                    )}
                  </div>
                </form>
              )}
          </details>
        ))}
      {!!runs.length && (
        <details>
          <summary>{t('执行记录', 'Run history')}</summary>
          {runs.map((x) => (
            <p key={x.id}>
              {new Date(x.createdAt).toLocaleString()} · {label(x.status)} ·{' '}
              {actors.find((a) => a.id === x.actorId)?.name}
            </p>
          ))}
        </details>
      )}
    </section>
  )
}
