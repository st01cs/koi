import { checkHistory } from '../../../../packages/operations/evidence.ts'
import type { RecordItem } from '../../../../packages/sdk/index.ts'
import { useText } from '../ui.tsx'

export function CheckHistory({ submission, stale }: { submission: RecordItem; stale: boolean }) {
  const { data } = submission
  const t = useText()
  if (typeof data.codeDigest !== 'string') return null
  const parsed = checkHistory.safeParse(data.checkHistory)
  const attempts = parsed.success ? parsed.data : []
  const labels = {
    pending: t('未验证', 'Unverified'),
    failed: t('失败', 'Failed'),
    passed: t('通过', 'Passed'),
  }
  const reasons = {
    exit: t('退出码非零', 'Nonzero exit'),
    failed: t('测试失败', 'Test failure'),
    incomplete: t('未完整执行', 'Incomplete coverage'),
    drift: t('验证期间内容已变更', 'Content changed during verification'),
    version: t('报告与本版不符', 'Report for different content'),
    'self-report': t('执行方自报，待独立复验', 'Executor claim awaiting independent verification'),
    verified: t('独立复验', 'Independent verification'),
  }
  return (
    <section className="w-stack" style={{ overflowWrap: 'anywhere' }} data-testid={`check-history-${submission.id}`}>
      <strong>
        {t('代码验证', 'Code verification')} · v{String(data.version)} · r{String(data.revision)}
        {stale && <> · {t('历史版本', 'Historical version')}</>}
      </strong>
      <small>
        {t('执行', 'Run')} {String(data.runId)} · diff:{data.codeDigest}
      </small>
      {typeof data.protectedDigest === 'string' && (
        <small>
          {t('恢复来源', 'Restore source')} · protected:{data.protectedDigest}
        </small>
      )}
      {Array.isArray(data.criteria) &&
        data.criteria.map((criterion, index) => {
          const current = attempts.findLast((attempt) => attempt.index === index)
          return (
            <div key={index}>
              <strong>
                {index + 1}. {criterion.criterion} · {labels[current?.outcome ?? 'pending']}
              </strong>
              {attempts
                .filter((attempt) => attempt.index === index)
                .map((attempt, i) => (
                  <details key={i}>
                    <summary>
                      {labels[attempt.outcome]} · {reasons[attempt.reason]} · {attempt.command} · {t('退出码', 'Exit')}{' '}
                      {attempt.exitCode ?? '—'}
                    </summary>
                    <div>
                      {attempt.environment} · {attempt.startedAt} → {attempt.finishedAt}
                    </div>
                    <div>
                      {attempt.source === 'executor' ? t('执行者', 'Executor') : t('验证者', 'Verifier')} ·{' '}
                      {attempt.actorId}
                    </div>
                    <div>
                      {t('上报结果', 'Reported result')} · {attempt.result}
                    </div>
                    <div>
                      {t('报告', 'Report')} · {attempt.report}
                    </div>
                    <div>
                      {t('受测内容', 'Tested content')} · {attempt.beforeDigest} → {attempt.afterDigest}
                    </div>
                    <div>
                      {t('未测项', 'Untested')} · {attempt.untested.join(', ') || t('未列出', 'None listed')}
                    </div>
                  </details>
                ))}
            </div>
          )
        })}
    </section>
  )
}
