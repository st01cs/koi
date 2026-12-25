import { idempotencyKey } from '../../idempotency.ts'
import { useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { AssignmentMode, Overview } from '../../../../../packages/operations/activity.ts'
import { Notice, useAction } from '../../ui.tsx'
import type { BotPanel, BotPanelProps } from '../panel.ts'

type Policy = Pick<Overview, 'assignmentMode' | 'level' | 'dailyCreates'>

function AssignmentPolicy({
  policy,
  admin,
  busy,
  t,
  save,
}: Pick<BotPanelProps, 'admin' | 't'> & {
  policy: Policy
  busy: boolean
  save: (values: Policy & { includePending: boolean }) => void
}) {
  const [mode, setMode] = useState<AssignmentMode>(policy.assignmentMode ?? 'notify')
  const [level, setLevel] = useState(policy.level)
  const [includePending, setIncludePending] = useState(false)
  const modes = {
    notify: {
      title: t('仅通知', 'Notify only'),
      detail: t('不自动接受或执行。', 'No automatic acceptance or run.'),
      min: 0,
    },
    accept: {
      title: t('自动接单', 'Auto-accept'),
      detail: t('就绪后接受，不启动执行。', 'Accept when ready without starting a run.'),
      min: 1,
    },
    execute: {
      title: t('自动接单并执行', 'Auto-accept and run'),
      detail: t(
        '需后台授权。Runner 领取时接受并执行，可能产生费用。',
        'Requires background access. Accept and run on Runner pickup. Charges may apply.',
      ),
      min: 2,
    },
  }
  const selected = modes[mode]
  const invalid = level < selected.min
  if (!admin)
    return (
      <p>
        {t('本项目的新指派', 'New assignments in this project')} · {selected.title}
      </p>
    )
  return (
    <form
      className="b-policy"
      onSubmit={(e) => {
        e.preventDefault()
        if (busy || invalid) return
        const dailyCreates = Number(new FormData(e.currentTarget).get('creates'))
        save({ assignmentMode: mode, level, dailyCreates, includePending })
        setIncludePending(false)
      }}
    >
      <fieldset disabled={busy} className="w-stack">
        <legend>{t('本项目的新指派', 'New assignments in this project')}</legend>
        <div className="b-modes">
          {(['notify', 'accept', 'execute'] as const).map((value) => {
            const option = modes[value]
            return (
              <label key={value} className="w-row">
                <input
                  type="radio"
                  name="assignmentMode"
                  data-testid={`assignment-mode-${value}`}
                  value={value}
                  checked={mode === value}
                  onChange={() => {
                    setMode(value)
                    setIncludePending(false)
                  }}
                />
                <span>
                  <strong>{option.title}</strong>
                  {option.min > 0 && <span className="w-small"> · L{option.min}+</span>}
                  <small>{option.detail}</small>
                </span>
              </label>
            )
          })}
        </div>
        <div className="b-fields">
          <label>
            {t('自治上限', 'Autonomy ceiling')}
            <select
              name="level"
              data-testid="assignment-level"
              value={level}
              onChange={(e) => {
                setLevel(Number(e.target.value))
                setIncludePending(false)
              }}
            >
              {[
                t('观察', 'Observe'),
                t('草稿', 'Draft'),
                t('执行', 'Execute'),
                t('协作', 'Collaborate'),
                t('建单', 'Create'),
              ].map((name, i) => (
                <option value={i} key={name}>
                  L{i} · {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t('每日建单上限', 'Daily issue limit')}
            <input name="creates" type="number" min="0" max="100" required defaultValue={policy.dailyCreates} />
          </label>
        </div>
        {invalid && (
          <p role="alert" className="w-error">
            {t(
              `${selected.title}至少需要 L${selected.min}。请调整自治上限或选择其他方式。`,
              `${selected.title} requires L${selected.min} or higher. Change the ceiling or choose another mode.`,
            )}
          </p>
        )}
        <div className="w-row wrap">
          <label className="w-row">
            <input
              type="checkbox"
              data-testid="assignment-include-pending"
              checked={includePending}
              disabled={mode === 'notify' || invalid}
              onChange={(e) => setIncludePending(e.target.checked)}
            />
            {t('本次也处理已有待接单的工作项', 'Include existing pending assignments this time')}
          </label>
          <button type="submit" className="w-btn primary" data-testid="assignment-save" disabled={invalid}>
            {t('保存项目策略', 'Save project policy')}
          </button>
        </div>
      </fieldset>
    </form>
  )
}

function Activity({ bot, project, client, canManage, admin, t, notify, openIssue }: BotPanelProps) {
  const root = `/bots/${bot.id}/activity`,
    path = `${root}?projectId=${project?.id}`
  const [cadence, setCadence] = useState('interval')
  const [windowed, setWindowed] = useState(false)
  const action = useAction()
  const { data, error, refetch } = useQuery({
    queryKey: [client.workspace, path],
    queryFn: () => client.v2<Overview>('GET', path),
    enabled: !!project && canManage && bot.kind === 'ordinary',
    refetchInterval: 5000,
  })
  const reload = () => void refetch()
  if (!canManage || bot.kind !== 'ordinary')
    return (
      <p>
        {t('仅普通 Bot 的维护者和管理员可查看。', 'Only maintainers and admins of ordinary Bots can view activity.')}
      </p>
    )
  if (!project) return <p>{t('先选择项目。', 'Select a project first.')}</p>
  if (!data) return error ? <Notice error={error} retry={reload} /> : <p>{t('加载中…', 'Loading…')}</p>
  const projectId = project.id
  const tasks: Record<string, string> = {
    heartbeat: t('心跳 · 可处理事项', 'Heartbeat · ready items'),
    blocked: t('巡查阻塞', 'Check blocked work'),
    review: t('巡查待评审', 'Check open reviews'),
  }
  const results: Record<string, string> = {
    idle: t('无待办', 'Idle'),
    attention: t('有待办', 'Needs attention'),
    rest: t('休息时段', 'Outside hours'),
    budget: t('已达每日上限', 'Daily limit reached'),
    denied: t('授权失效', 'Access denied'),
    missed: t('已跳过', 'Skipped'),
    timeout: t('超时', 'Timed out'),
  }
  function save(endpoint: string, body: object, method = 'POST') {
    void action.run(async () => {
      await client.v2(method, root + endpoint, body, idempotencyKey())
      await refetch()
      notify(t('活动已更新', 'Activity updated'))
    })
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const values = new FormData(e.currentTarget)
    const [hour, minute] = String(values.get('time')).split(':').map(Number)
    const rule =
      cadence === 'interval'
        ? { minutes: Number(values.get('minutes')) }
        : cadence === 'once'
          ? { at: new Date(String(values.get('at'))).toISOString() }
          : cadence === 'cron'
            ? { expression: values.get('expression') }
            : { hour, minute, weekday: cadence === 'weekly' ? Number(values.get('weekday')) : undefined }
    save('/schedules', {
      projectId,
      task: values.get('task'),
      cadence: { type: cadence, ...rule },
      zone: values.get('zone'),
      dailyLimit: Number(values.get('limit')),
      maxSeconds: Number(values.get('seconds')),
      missed: values.get('missed'),
      window: windowed ? { start: Number(values.get('start')), end: Number(values.get('end')) } : undefined,
    })
  }
  const busy = action.busy
  return (
    <div className="w-stack" data-testid="activity-panel" style={{ overflowWrap: 'anywhere' }}>
      <div className="w-row wrap">
        <h3 className="w-grow">
          {project.name} · L{data.level}
        </h3>
        <button className="w-btn" type="button" onClick={reload}>
          {t('刷新', 'Refresh')}
        </button>
      </div>
      <Notice error={action.error || error} retry={reload} />
      <AssignmentPolicy
        key={`${path}:${data.assignmentMode}:${data.level}:${data.dailyCreates}`}
        policy={data}
        admin={admin}
        busy={busy}
        t={t}
        save={(values) => save('/policy', { projectId, ...values }, 'PUT')}
      />
      <h3>{t('心跳与例行任务', 'Heartbeat and routines')}</h3>
      <div className="b-note">
        {t(
          '检查只统计当前项目待办，不调用模型、不续租。周期检查默认关闭。',
          'Checks count current project work. They never call a model or renew a lease. Schedules are off by default.',
        )}
      </div>
      {!data.schedules.length && <p>{t('尚未安排检查。', 'No checks scheduled.')}</p>}
      {data.schedules.map((s) => (
        <section className="b-note w-stack" key={s.id} data-testid={`activity-job-${s.id}`}>
          <strong>
            {tasks[s.spec.task]} · {s.spec.zone}
          </strong>
          <span>
            {s.enabled && s.nextAt
              ? `${t('下次', 'Next')} ${new Date(s.nextAt).toLocaleString(undefined, { timeZone: s.spec.zone })}`
              : t('已停用', 'Inactive')}{' '}
            · {s.used}/{s.spec.dailyLimit}
          </span>
          {s.lastResult && (
            <span>
              {t('最近一次', 'Last result')} · {results[s.lastResult]} ·{' '}
              {s.lastAt && new Date(s.lastAt).toLocaleString()}
            </span>
          )}
          {admin && (
            <div className="w-row wrap">
              <button
                className="w-btn"
                type="button"
                disabled={busy || !s.enabled}
                data-testid={`activity-now-${s.id}`}
                onClick={() => save('/schedules/' + s.id, { action: 'now' })}
              >
                {t('立即检查', 'Check now')}
              </button>
              <button
                className="w-btn"
                type="button"
                disabled={busy}
                onClick={() => save('/schedules/' + s.id, { action: s.enabled ? 'pause' : 'resume' })}
              >
                {s.enabled ? t('暂停', 'Pause') : t('恢复', 'Resume')}
              </button>
            </div>
          )}
        </section>
      ))}
      {admin && (
        <details>
          <summary data-testid="activity-new">{t('添加检查', 'Schedule a check')}</summary>
          <form className="w-stack" onSubmit={submit}>
            <div className="b-fields">
              <label>
                {t('内容', 'Task')}
                <select name="task">
                  {Object.entries(tasks).map(([v, label]) => (
                    <option key={v} value={v}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t('频率', 'Frequency')}
                <select value={cadence} onChange={(e) => setCadence(e.target.value)}>
                  {Object.entries({
                    interval: t('间隔', 'Interval'),
                    daily: t('每天', 'Daily'),
                    weekly: t('每周', 'Weekly'),
                    once: t('一次', 'Once'),
                    cron: 'Cron',
                  }).map(([v, label]) => (
                    <option value={v} key={v}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              {cadence === 'interval' && (
                <label>
                  {t('间隔分钟', 'Minutes')}
                  <input name="minutes" type="number" min="1" max="10080" defaultValue="30" required />
                </label>
              )}
              {cadence === 'once' && (
                <label>
                  {t('本机时间', 'Local device time')}
                  <input type="datetime-local" name="at" required />
                </label>
              )}
              {cadence === 'cron' && (
                <label>
                  {t('分 时 * * 星期', 'Minute hour * * weekday')}
                  <input name="expression" defaultValue="0 9 * * 1" required />
                </label>
              )}
              {cadence === 'weekly' && (
                <label>
                  {t('星期 (0 为周日)', 'Weekday (Sunday = 0)')}
                  <input type="number" min="0" max="6" defaultValue="1" name="weekday" required />
                </label>
              )}
              {['daily', 'weekly'].includes(cadence) && (
                <label>
                  {t('时间', 'Time')}
                  <input type="time" defaultValue="09:00" name="time" required />
                </label>
              )}
              <label>
                {t('时区', 'Time zone')}
                <input name="zone" defaultValue={Intl.DateTimeFormat().resolvedOptions().timeZone} required />
              </label>
              <label>
                {t('每日次数上限', 'Checks per day')}
                <input type="number" name="limit" min="1" max="1440" defaultValue="24" required />
              </label>
              <label>
                {t('最大秒数', 'Timeout in seconds')}
                <input type="number" name="seconds" min="1" max="60" defaultValue="5" required />
              </label>
              <label>
                {t('错过时', 'If missed')}
                <select name="missed">
                  <option value="once">{t('补一次', 'Catch up once')}</option>
                  <option value="skip">{t('跳过', 'Skip')}</option>
                </select>
              </label>
              <label>
                <input type="checkbox" checked={windowed} onChange={(e) => setWindowed(e.target.checked)} />
                {t('限制时段', 'Restrict hours')}
              </label>
              {windowed && (
                <>
                  <label>
                    {t('开始小时', 'Start hour')}
                    <input type="number" min="0" max="23" defaultValue="9" name="start" required />
                  </label>
                  <label>
                    {t('结束小时', 'End hour')}
                    <input type="number" min="0" max="23" defaultValue="18" name="end" required />
                  </label>
                </>
              )}
            </div>
            <button
              className="w-btn"
              data-testid="activity-save"
              type="submit"
              disabled={busy || bot.state !== 'active'}
            >
              {t('启用检查', 'Enable checks')}
            </button>
          </form>
        </details>
      )}
      {data.checks.length > 0 && (
        <details>
          <summary>{t('检查记录', 'Check history')}</summary>
          {data.checks.map((a) => (
            <p key={a.id}>
              {new Date(a.createdAt).toLocaleString()} · {tasks[a.task]} · {results[a.result]} · {a.count}
            </p>
          ))}
        </details>
      )}
      <h3>{t('唤醒与合并', 'Wake queue')}</h3>
      {!data.wakes.length && <p>{t('没有唤醒记录。', 'No wakes yet.')}</p>}
      {data.wakes.map((w) => (
        <div className="w-row wrap" key={w.id}>
          <div className="w-grow">
            {w.source} · {w.state} · {new Date(w.dueAt).toLocaleString()} {w.merged > 0 && ` +${w.merged}`} {w.reason}{' '}
            {w.runId && `Run ${w.runId}`}
            {w.chainId && (
              <details>
                <summary>{t('因果链', 'Causal chain')}</summary>
                <small>
                  {w.chainId} · {t('深度', 'Depth')} {w.depth}/10 · {t('同对', 'Pair')} {w.rounds}/6 ·{' '}
                  {t('无进展', 'Idle')} {w.idle}/3 · {t('派生', 'Derived')} {w.derived}/20
                </small>
              </details>
            )}
          </div>
          {w.issueId && (
            <button type="button" className="w-btn" onClick={() => openIssue(w.issueId!)}>
              {t('查看工作项', 'View issue')}
            </button>
          )}
          {admin &&
            w.reason &&
            w.chainId &&
            (w.state === 'paused' || (w.state === 'handled' && w.reason === 'derived')) && (
              <button
                type="button"
                className="w-btn"
                disabled={busy}
                onClick={() => save(`/chains/${w.chainId}/resume`, { reason: 'Reviewed in activity panel' })}
              >
                {t('授权恢复', 'Authorize recovery')}
              </button>
            )}
        </div>
      ))}
      {data.flows.length > 0 && <h3>{t('主辅编排', 'Orchestration')}</h3>}
      {data.flows.map((f) => (
        <div key={f.primaryId} className="b-note">
          {f.primaryId} · {Math.min(f.stage + 1, f.stages.length)}/{f.stages.length} · {f.state} ·{' '}
          {t('已汇总', 'Reconciled')} {f.results.length}
          {admin && f.state === 'confirm' && (
            <button
              type="button"
              className="w-btn"
              disabled={busy}
              onClick={() =>
                save(`/flow/${f.primaryId}/confirm`, { stage: f.stage, reason: 'Reviewed in activity panel' })
              }
            >
              {t('确认阶段', 'Confirm stage')}
            </button>
          )}
        </div>
      ))}
    </div>
  )
}
export default { id: 'activity', order: 7, label: ['自主活动', 'Activity'], Component: Activity } satisfies BotPanel
