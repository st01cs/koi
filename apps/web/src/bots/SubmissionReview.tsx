import { useState } from 'react'
import { actorLabel, Notice, useAction, useScope, useText } from '../ui.tsx'
import { CheckHistory } from './CheckHistory.tsx'
import { type BotResult, canReview, type ReviewAction, reviewBody, reviewError } from './review.ts'

export function SubmissionReview({ result, references }: { result: BotResult; references: boolean }) {
  const { submission, review, checks, mode } = result
  const { id, data } = submission
  const { actor, actors, client, refresh } = useScope()
  const t = useText()
  const action = useAction()
  const [comment, setComment] = useState('')
  const [sent, setSent] = useState<ReviewAction>()
  const pending = !review && (mode === 'review' || mode === 'review-and-complete')
  const editable = pending && canReview(actor, submission)
  const manualChecks = data.codeDigest ? [] : checks
  const reviewer = review?.actorId ?? data.reviewerId ?? data.toId
  const participant = actors.find((a) => a.id === reviewer)
  const name = participant ? actorLabel(participant) : (review?.managedActor ?? t('未知参与者', 'Unknown participant'))
  const labels = {
    pending: t('待验证', 'Pending'),
    passed: t('通过', 'Passed'),
    failed: t('未通过', 'Failed'),
    waived: t('已豁免', 'Waived'),
  }
  const choices: ReviewAction[] =
    mode === 'review-and-complete' ? ['complete', 'approve', 'changes'] : ['approve', 'changes']
  const actions = {
    complete: t('评审通过并完成', 'Approve and complete'),
    approve: t('仅批准', 'Approve only'),
    changes: t('请求修改', 'Request changes'),
  }
  const messages = {
    complete: t('评审通过，工作项已完成。', 'Approved and completed the issue.'),
    approve: t('已批准此版本，工作项尚未完成。', 'Approved this version. The issue remains open.'),
    changes: t('已请求修改。', 'Changes requested.'),
  }
  function submit(choice: ReviewAction, form: HTMLFormElement) {
    const body = reviewBody(choice, comment, checks, new FormData(form))
    if (!body || sent) return
    void action.run(async () => {
      try {
        await client.post(`/submissions/${id}/review`, body)
        setSent(choice)
      } finally {
        refresh()
      }
    })
  }
  return (
    <div className="w-review">
      <CheckHistory submission={submission} stale={mode === 'stale'} />
      {editable && !sent ? (
        <form
          className="w-stack"
          aria-label={`${t('评审交付', 'Review submission')} v${data.version}`}
          onSubmit={(e) => {
            e.preventDefault()
            e.stopPropagation()
          }}
        >
          {manualChecks.map(({ index, criterion, result, verificationId, evidence }) => (
            <div className="w-review-check" key={`${index}:${verificationId ?? result}`}>
              <strong>
                {index + 1}. {criterion}
              </strong>
              {evidence.length > 0 && (
                <small>
                  {t('已记录证据', 'Recorded evidence')} · {evidence.join(', ')}
                </small>
              )}
              <label>
                {t('验证结果', 'Result')}
                <select
                  aria-label={`${criterion} · ${t('验证结果', 'Result')}`}
                  name={`result-${index}`}
                  data-testid={`review-check-${id}-${index}`}
                  defaultValue={result}
                  disabled={action.busy || result === 'waived'}
                >
                  {Object.entries(labels).map(([value, label]) =>
                    value !== 'waived' || result === value ? (
                      <option value={value} key={value}>
                        {label}
                      </option>
                    ) : null,
                  )}
                </select>
              </label>
              <label>
                {t('证据（逗号分隔）', 'Evidence (comma-separated)')}
                <input
                  aria-label={`${criterion} · ${t('证据', 'Evidence')}`}
                  name={`evidence-${index}`}
                  data-testid={`review-evidence-${id}-${index}`}
                  disabled={action.busy || result === 'waived'}
                  placeholder={
                    references
                      ? t('留空使用本次交付证据', 'Defaults to submission evidence')
                      : t('通过时请提供证据', 'Required to pass')
                  }
                />
              </label>
            </div>
          ))}
          <label>
            {t('评审意见（请求修改时必填）', 'Review comment (required for changes)')}
            <textarea
              rows={2}
              maxLength={16000}
              data-testid={`review-comment-${id}`}
              value={comment}
              disabled={action.busy}
              onChange={(e) => setComment(e.target.value)}
              placeholder={t('指出需要修改的内容和预期结果…', 'Describe what to change and the expected result…')}
            />
          </label>
          <Notice error={reviewError(action.error, t)} />
          <div className="w-row wrap w-review-actions">
            {choices.map((choice) => (
              <button
                type="button"
                className={choice === choices[0] ? 'w-btn primary' : 'w-btn'}
                key={choice}
                data-testid={`review-${choice}-${id}`}
                disabled={
                  action.busy ||
                  (choice === 'changes' && !comment.trim()) ||
                  (choice === 'complete' && !!data.codeDigest && !data.verified)
                }
                onClick={(e) => {
                  e.stopPropagation()
                  submit(choice, e.currentTarget.form!)
                }}
              >
                {actions[choice]}
              </button>
            ))}
          </div>
        </form>
      ) : (
        <>
          {checks.map(({ index, criterion, result, evidence }) => (
            <div key={index} className="w-review-saved">
              {index + 1}. {criterion} · <strong>{labels[result]}</strong>
              {evidence.length > 0 && (
                <div>
                  {t('证据', 'Evidence')} · {evidence.join(', ')}
                </div>
              )}
            </div>
          ))}
          {mode === 'stale' && data.status === 'open' && (
            <small>{t('版本已变更，请查看最新提交。', 'Version changed. Check the latest submission.')}</small>
          )}
          {pending && !sent && !!reviewer && (
            <small>
              {t('指定评审人', 'Assigned reviewer')} · {name}
            </small>
          )}
        </>
      )}
      <div role="status">
        {sent && (!review || sent === 'complete') && <strong>{messages[sent]}</strong>}
        {review && (
          <div className="w-review-saved">
            {t('评审人', 'Reviewer')} · <strong>{name}</strong> ·{' '}
            {review.data.decision === 'approve' ? t('已批准', 'Approved') : t('请求修改', 'Requested changes')}
            {typeof review.data.comment === 'string' && <div className="w-prose">{review.data.comment}</div>}
          </div>
        )}
      </div>
    </div>
  )
}
