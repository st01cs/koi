import { useEffect, useRef, useState } from 'react'
import { resourceStatus, type Status } from '../../runner/desktop-resource-schema.ts'

const reasons: Record<string, [string, string]> = {
  schedule: ['不在运行时段', 'Outside schedule'],
  monitor: ['无法读取系统状态', 'System readings unavailable'],
  critical: ['资源紧张，请检查磁盘和内存', 'Critical pressure. Check disk and memory.'],
  pressure: ['资源压力或恢复中', 'Resource pressure or recovery'],
  focus: ['专注中', 'Focus active'],
  acOnly: ['需接通电源', 'Connect power'],
  save: ['电量极低，请保存工作', 'Save work now. Battery critical.'],
  low: ['电量不足', 'Low battery'],
  heavy: ['低于 30%，暂停重型及未分类后台任务', 'Below 30%. Heavy and unclassified background jobs paused.'],
}
export function ResourceReasons({ status, zh }: { status: Status; zh: boolean }) {
  const { reading } = status
  return status.reasons.map((reason) => {
    const pressure = reading && (reason === 'pressure' || reason === 'critical')
    return (
      <p key={reason}>
        {reasons[reason]?.[zh ? 0 : 1]}
        {pressure &&
          (zh
            ? ` · 一分钟负载 ${reading.load}% · 可用磁盘 ${reading.diskMiB} MiB · 内存压力${reading.memory === 1 ? '正常' : '升高'}`
            : ` · One-minute load ${reading.load}% · Free disk ${reading.diskMiB} MiB · Memory pressure ${reading.memory === 1 ? 'normal' : 'elevated'}`)}
      </p>
    )
  })
}
const lines = (value: FormDataEntryValue | null) =>
  String(value ?? '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)

export function Resources({ zh, call }: { zh: boolean; call: (input: unknown) => Promise<unknown> }) {
  const t = (cn: string, en: string) => (zh ? cn : en)
  const [status, setStatus] = useState<Status>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [saved, setSaved] = useState(false)
  const [preview, setPreview] = useState('')
  const [minutes, setMinutes] = useState(30)
  const [now, setNow] = useState(Date.now)
  const invoke = useRef(call)
  useEffect(() => {
    invoke.current = call
  }, [call])
  const pending = useRef(false)
  const revision = useRef(0)
  useEffect(() => {
    let active = true
    let polling = false
    async function refresh() {
      if (pending.current || polling) return
      polling = true
      const token = revision.current
      try {
        const data = resourceStatus.parse(await invoke.current({ action: 'status' }))
        if (active && token === revision.current) setStatus(data)
      } catch {
        if (active && token === revision.current) setStatus(undefined)
      } finally {
        polling = false
      }
    }
    void refresh()
    const poll = setInterval(refresh, 5000)
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => {
      active = false
      clearInterval(poll)
      clearInterval(tick)
    }
  }, [])
  async function save(input: unknown) {
    if (pending.current) return
    revision.current++
    pending.current = true
    setBusy(true)
    setError(false)
    setSaved(false)
    try {
      setStatus(resourceStatus.parse(await call(input)))
      setSaved(true)
    } catch {
      setError(true)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  if (!status)
    return <section role="status">{t('资源状态未知，正在重试', 'Resource status unknown. Retrying.')}</section>
  const { schedule, reading, until } = status
  const yes = (allowed: boolean) => (allowed ? t('允许', 'Allowed') : t('受限', 'Blocked'))
  return (
    <div onChange={() => setSaved(false)}>
      <section>
        <h2>{t('本机准入 · 单槽', 'Local admission · one slot')}</h2>
        <p>
          {t('前台', 'Foreground')} · {yes(status.foreground)}　{t('后台', 'Background')} · {yes(status.background)}　
          {t('继续执行', 'Continue')} · {yes(status.continue)}
        </p>
        <p>{t('仍需账号额度、授权与租约。', 'Account quota, permissions and lease still apply.')}</p>
        {reading?.memory === 2 && (
          <p>
            {t('内存压力警告，最多同时执行 1 个任务。', 'Memory pressure warning. At most one task can run at a time.')}
          </p>
        )}
        <ResourceReasons status={status} zh={zh} />
        <details>
          <summary>{t('本机诊断', 'Local diagnostics')}</summary>
          <p>
            {t('服务常驻内存', 'Service RSS')} {status.rssMiB} MiB
          </p>
          {reading && (
            <>
              <p>
                {t('整机一分钟负载估算', 'Estimated one-minute host load')} {reading.load}% ·{' '}
                {t('可用磁盘', 'Free disk')} {reading.diskMiB} MiB
              </p>
              <p>
                {t('内存压力', 'Memory pressure')}{' '}
                {reading.memory === 1
                  ? t('正常', 'Normal')
                  : reading.memory === 2
                    ? t('警告', 'Warning')
                    : t('严重', 'Critical')}{' '}
                · {reading.battery === null ? t('接电或无电池', 'AC or no battery') : `${reading.battery}%`}
              </p>
            </>
          )}
          <button
            type="button"
            onClick={() =>
              setPreview(
                JSON.stringify(
                  {
                    version: 1,
                    checks: {
                      monitor: !!reading,
                      pressure: status.level,
                      foreground: status.foreground,
                      background: status.background,
                      continue: status.continue,
                    },
                    metrics: { rssMiB: status.rssMiB, reading },
                  },
                  null,
                  2,
                ),
              )
            }
          >
            {t('预览资源报告', 'Preview resource report')}
          </button>
          {preview && (
            <div>
              <p>
                {t(
                  '仅包含准入检查和资源读数，不会上传。',
                  'Admission checks and resource readings only. Nothing is uploaded.',
                )}
              </p>
              <textarea aria-label={t('报告', 'Report')} readOnly rows={10} style={{ width: '100%' }} value={preview} />
              <button type="button" onClick={() => setPreview('')}>
                {t('关闭', 'Close')}
              </button>
              <a
                download="koi-resources.json"
                href={`data:application/json;charset=utf-8,${encodeURIComponent(preview)}`}
              >
                {t('确认下载本机副本', 'Confirm local download')}
              </a>
            </div>
          )}
        </details>
      </section>
      <section>
        <h2>{t('通知静音', 'Quiet notifications')}</h2>
        <p>{t('仅影响普通系统提醒，角标、安全警示和任务不受影响。', 'Badges, security alerts and work continue.')}</p>
        <p>
          {status.muted ? t('已静音', 'Muted') : t('未静音', 'Not muted')}{' '}
          {status.muteUntil > now && new Date(status.muteUntil).toLocaleString()}
        </p>
        <div className="rd-actions">
          {[15, 60, 120].map((m) => (
            <button type="button" key={m} disabled={busy} onClick={() => save({ action: 'mute', minutes: m })}>
              {m} {t('分钟', 'min')}
            </button>
          ))}
          <button type="button" disabled={busy} onClick={() => save({ action: 'mute', minutes: 'today' })}>
            {t('今天剩余时间', 'Rest of today')}
          </button>
          <button type="button" disabled={busy} onClick={() => save({ action: 'mute', minutes: 0 })}>
            {t('结束临时静音', 'End temporary mute')}
          </button>
        </div>
        <form
          key={JSON.stringify(status.quiet)}
          onSubmit={(event) => {
            event.preventDefault()
            const f = new FormData(event.currentTarget)
            void save({ action: 'quiet', hours: { from: f.get('from'), to: f.get('to') } })
          }}
        >
          <label>
            {t('每天从（本地时间）', 'Daily from (local time)')}
            <input type="time" required name="from" defaultValue={status.quiet?.from ?? '22:00'} />
          </label>
          <label>
            {t('到', 'Until')}
            <input type="time" required name="to" defaultValue={status.quiet?.to ?? '08:00'} />
          </label>
          <button disabled={busy} type="submit">
            {t('保存每日静音', 'Save daily quiet hours')}
          </button>
          <button disabled={busy || !status.quiet} type="button" onClick={() => save({ action: 'quiet', hours: null })}>
            {t('取消每日静音', 'Disable daily quiet hours')}
          </button>
        </form>
      </section>
      <section>
        <h2>{t('专注 · 仅阻止新后台任务', 'Focus · block new background jobs only')}</h2>
        {until > now && (
          <p>
            {t('剩余秒数', 'Seconds remaining')} {Math.ceil((until - now) / 1000)}
          </p>
        )}
        <label>
          {t('分钟', 'Minutes')}{' '}
          <datalist id="focus-presets">
            {[15, 30, 60, 120].map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </datalist>
          <input
            type="number"
            list="focus-presets"
            min={1}
            max={1440}
            value={minutes || ''}
            onChange={(e) => setMinutes(Number(e.target.value))}
          />
        </label>
        <button type="button" disabled={busy || !minutes} onClick={() => save({ action: 'focus', minutes })}>
          {t('开始', 'Start')}
        </button>
        <button type="button" disabled={busy} onClick={() => save({ action: 'focus', minutes: 'today' })}>
          {t('至本机午夜', 'Until local midnight')}
        </button>
        <button type="button" disabled={busy} onClick={() => save({ action: 'focus', minutes: 0 })}>
          {t('结束专注', 'End focus')}
        </button>
      </section>
      <section>
        <h2>{t('电源与时段', 'Power and schedule')}</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const f = new FormData(e.currentTarget)
            void save({
              action: 'schedule',
              schedule: {
                zone: f.get('zone'),
                windows: lines(f.get('windows')),
                excluded: lines(f.get('excluded')),
                strict: f.has('strict'),
                acOnly: f.has('acOnly'),
              },
            })
          }}
        >
          <p>
            <label>
              <input name="acOnly" type="checkbox" defaultChecked={schedule.acOnly} />{' '}
              {t('仅接电时启动后台任务', 'Start background jobs only on AC')}
            </label>
          </p>
          <label>
            {t('固定时区', 'Fixed time zone')}{' '}
            <select name="zone" defaultValue={schedule.zone}>
              {['UTC', ...Intl.supportedValuesOf('timeZone')].map((zone) => (
                <option key={zone}>{zone}</option>
              ))}
            </select>
          </label>
          <p>
            <label>
              {t(
                '每行一个时段，周一为 1，周日为 7。留空不限。',
                'One window per line. Monday is 1, Sunday is 7. Blank allows all.',
              )}
              <br />
              <textarea
                name="windows"
                placeholder={'12345 09:00-18:00\n67 22:00-02:00'}
                defaultValue={schedule.windows.join('\n')}
              />
            </label>
          </p>
          <p>
            <label>
              {t('排除日期，每行一天', 'Excluded dates, one per line')}
              <br />
              <textarea name="excluded" placeholder="YYYY-MM-DD" defaultValue={schedule.excluded.join('\n')} />
            </label>
          </p>
          <p>
            <label>
              <input name="strict" type="checkbox" defaultChecked={schedule.strict} />
              {t(
                '严格时段。保存后时段外的运行也会停止。',
                'Strict schedule. Saving stops active jobs outside the windows.',
              )}
            </label>
          </p>
          <button disabled={busy} type="submit">
            {t('保存策略', 'Save policy')}
          </button>
        </form>
      </section>
      <section>
        <h2>{t('账号每日后台额度', 'Daily background quota per account')}</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const f = new FormData(e.currentTarget)
            void save({ action: 'limit', account: f.get('account'), limit: Number(f.get('limit')) })
          }}
        >
          <label>
            {t('账号 UUID', 'Account UUID')} <input name="account" required autoComplete="off" maxLength={36} />
          </label>
          <label>
            {t('次数，默认 0', 'Starts, default 0')} <input name="limit" type="number" required min={0} max={10000} />
          </label>
          <button disabled={busy} type="submit">
            {t('确认额度', 'Confirm quota')}
          </button>
        </form>
      </section>
      <p role="status">
        {error
          ? t('未保存，请检查输入和服务。', 'Not saved. Check input and service.')
          : saved
            ? t('已保存', 'Saved')
            : null}
      </p>
    </div>
  )
}
