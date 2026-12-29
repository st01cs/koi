import { Copy, Laptop, Plus } from 'lucide-react'
import { useState } from 'react'
import type { Client } from '../../../../packages/sdk/index.ts'
import { idempotencyKey } from '../idempotency.ts'
import { Notice, useAction, useText } from '../ui.tsx'
import type { Link, Runner } from './model.ts'
import './runners.css'

export type Actions = { client: Client; reload: () => void }
export function time(value: string | null | undefined) {
  return value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : '—'
}
export function useProfileStatus() {
  const t = useText()
  return {
    ready: t('基础检查通过', 'Checks passed'),
    login: t('请在设备上登录后重新扫描', 'Sign in on the device and rescan'),
    unknown: t('待验证，请核对本机配置', 'Verify local configuration'),
    unsupported: t(
      '检查未通过。请在设备上运行 koi-runner scan 查看原因。',
      'Check failed. Run koi-runner scan on the device to see why.',
    ),
  }
}
export function RunnerLabel({ d }: { d: Runner }) {
  const t = useText()
  const state = d.revoked
    ? t('已撤销', 'Revoked')
    : !d.paired
      ? t('待连接', 'Not paired')
      : d.report?.paused
        ? t('本机暂停', 'Paused locally')
        : d.paused
          ? t('已暂停', 'Paused')
          : d.online
            ? t('在线', 'Online')
            : t('离线', 'Offline')
  return (
    <span className="r-identity">
      <span className="r-symbol">
        <Laptop size={19} />
      </span>
      <span>
        <strong>{d.name}</strong> ·{' '}
        <span className="r-status" data-ready={d.online && !d.revoked && !d.paused && !d.report?.paused}>
          {state}
        </span>
        <small>
          {d.report &&
            `${d.report.os} / ${d.report.arch} · ${d.report.profiles?.length ?? 0} ${t('项发现', 'profiles')} · `}
          {d.slots} {t('个槽位', 'slots')}
        </small>
      </span>
    </span>
  )
}
export type Pairing = { id: string; pairCode: string; pairUntil: string }
export function PairCommand({ client, pair }: { client: Client; pair: Pairing }) {
  const t = useText()
  const [copied, setCopied] = useState(false)
  const action = useAction()
  return (
    <div className="r-note w-stack" role="status">
      <strong>{t('等待连接', 'Waiting for connection')}</strong>
      <span>
        {t(
          '在目标设备上执行一次。命令包含配对码，请勿转发。有效期至',
          'Run once on the target device. Keep the command private. Expires',
        )}{' '}
        {time(pair.pairUntil)}
      </span>
      <button
        className="w-btn"
        type="button"
        disabled={action.busy || Date.parse(pair.pairUntil) <= Date.now()}
        onClick={() =>
          void action.run(async () => {
            if (Date.parse(pair.pairUntil) <= Date.now())
              throw Error(t('配对码过期，请重新配对。', 'Code expired. Pair again.'))
            if (!navigator.clipboard)
              throw Error(
                t('请通过 HTTPS 或 localhost 打开 koi 后复制。', 'Open koi on HTTPS or localhost to copy securely.'),
              )
            await navigator.clipboard.writeText(
              `koi-runner connect --url ${location.origin} --workspace ${client.workspace} --device ${pair.id} --code ${pair.pairCode}`,
            )
            setCopied(true)
          })
        }
      >
        <Copy size={14} />
        {copied ? t('已复制', 'Copied') : t('复制连接命令', 'Copy connection command')}
      </button>
      <Notice error={action.error} />
    </div>
  )
}
export function Connect({ client, reload, devices, admin }: { admin: boolean; devices: Runner[] } & Actions) {
  const t = useText(),
    action = useAction()
  const [open, setOpen] = useState(false)
  const [pair, setPair] = useState<Pairing>()
  const [browser, setBrowser] = useState(false)
  const [session, setSession] = useState<{ id: string; pairUntil: string }>()
  const waiting = pair && !devices.some((d) => d.id === pair.id && (d.paired || d.revoked))
  return (
    <div className="w-stack">
      <button
        type="button"
        className="w-btn"
        data-testid="runner-new"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Plus size={15} />
        {t('连接新 Runner', 'Connect a new Runner')}
      </button>
      {open && (
        <form
          className="r-card w-stack"
          onSubmit={(e) => {
            e.preventDefault()
            if (session || action.busy || waiting) return
            const f = new FormData(e.currentTarget)
            void action.run(async () => {
              if (browser) {
                const result = await client.v2<{ id: string; pairUntil: string }>(
                  'POST',
                  '/devices',
                  {
                    name: f.get('name'),
                    purpose: f.get('purpose'),
                    trust: 1,
                    slots: 1,
                    browserChallenge: f.get('challenge'),
                  },
                  idempotencyKey(),
                )
                setSession(result)
                reload()
                return
              }
              const result = await client.v2<Pairing>(
                'POST',
                '/devices',
                { name: f.get('name'), purpose: f.get('purpose'), trust: 1, slots: 1 },
                idempotencyKey(),
              )
              setPair(result)
              reload()
            })
          }}
        >
          <div className="r-fields">
            <label>
              {t('设备名称', 'Device name')}
              <input
                data-testid="runner-name"
                required
                name="name"
                maxLength={100}
                defaultValue={`${t('我的设备', 'My device')} ${devices.length + 1}`}
              />
            </label>
            <label>
              {t('用途', 'Purpose')}
              <select key={String(browser)} name="purpose">
                <option value="personal">{t('个人', 'Personal')}</option>
                {admin && (
                  <>
                    <option value="shared">{t('共享，逐项审批', 'Shared, subject to approval')}</option>
                    {!browser && <option value="dedicated">{t('专用', 'Dedicated')}</option>}
                    {!browser && <option value="temporary">{t('临时', 'Temporary')}</option>}
                  </>
                )}
              </select>
            </label>
          </div>
          <p>
            {t(
              '仅允许隔离环境，单并发。配对不授予 Bot 执行权。',
              'Isolated environments only. One slot. Pairing grants no execution rights.',
            )}
          </p>
          <small>
            {t(
              '在新设备上打开 Runner 桌面端，选择浏览器配对并复制验证值。使用命令行时，无需勾选下方选项。',
              'Open the Runner desktop app on the new device, start browser pairing and copy the challenge. For CLI setup, leave the box unchecked.',
            )}
          </small>
          <label>
            <input
              type="checkbox"
              checked={browser}
              disabled={action.busy || !!waiting || !!session}
              onChange={(e) => setBrowser(e.target.checked)}
            />
            {t('通过浏览器配对桌面端', 'Pair desktop through this browser')}
          </label>
          {browser && !session && (
            <label>
              {t(
                '仅粘贴自己桌面端为此服务生成的验证值，切勿使用他人发来的值。',
                'Paste only the challenge from your own desktop for this service. Never use one sent by someone else.',
              )}
              <input required name="challenge" pattern="[0-9a-f]{64}" autoComplete="off" />
            </label>
          )}
          {session && (
            <div role="status" className="r-note w-stack">
              {t(
                '将此引用粘贴到桌面端，核对并确认。有效期至',
                'Paste this reference into the desktop app to review and confirm. Expires',
              )}{' '}
              {time(session.pairUntil)}
              <input
                readOnly
                aria-label={t('配对引用', 'Pairing reference')}
                value={`${client.workspace}/${session.id}`}
                onFocus={(e) => e.target.select()}
              />
              <button
                type="button"
                className="w-btn"
                disabled={action.busy}
                onClick={() =>
                  void action.run(async () => {
                    await client.v2('PATCH', `/devices/${session.id}`, { action: 'revoke' }, idempotencyKey())
                    setSession(undefined)
                    reload()
                  })
                }
              >
                {t('撤销此设备', 'Revoke this device')}
              </button>
              <button type="button" className="w-btn" onClick={() => setSession(undefined)}>
                {t('完成', 'Done')}
              </button>
            </div>
          )}
          {!session && (
            <button
              type="submit"
              className="w-btn primary"
              disabled={action.busy || !!waiting}
              data-testid="runner-register"
            >
              {browser ? t('批准桌面配对', 'Approve desktop pairing') : t('创建连接命令', 'Generate command')}
            </button>
          )}
          {waiting && <PairCommand client={client} pair={pair} />}
          {pair && !waiting && (
            <span>{t('已处理，请检查列表中的设备状态。', 'Check the device status in the list.')}</span>
          )}
          <Notice error={action.error} />
        </form>
      )}
    </div>
  )
}
export function Lifecycle({
  scope,
  target,
  runs,
  save,
  busy,
}: {
  scope: 'agent' | 'link' | 'runner'
  target: Pick<Link, 'paused' | 'pausedUntil'> & { state?: Link['state'] }
  runs: number
  save: (body: object) => void
  busy: boolean
}) {
  const t = useText()
  const [minutes, setMinutes] = useState(0)
  const label =
    scope === 'agent'
      ? 'Agent'
      : scope === 'link'
        ? t('此 Bot 的关联', 'this Bot link')
        : t('空间内 Runner', 'workspace Runner')
  const draining = target.state === 'draining'
  return (
    <div className="w-row wrap">
      {draining ? (
        <button
          type="button"
          className="w-btn"
          data-testid={`${scope}-cancel`}
          disabled={busy}
          onClick={() => save({ action: 'cancel' })}
        >
          {t('取消等待解除', 'Cancel drain')}
        </button>
      ) : (
        <>
          {!target.paused && (
            <select
              aria-label={t('暂停时长', 'Pause duration')}
              value={minutes}
              onChange={(e) => setMinutes(Number(e.target.value))}
            >
              <option value={0}>{t('手动恢复', 'Until resumed')}</option>
              <option value={30}>{t('30 分钟', '30 minutes')}</option>
              <option value={120}>{t('2 小时', '2 hours')}</option>
              <option value={1440}>{t('1 天', '1 day')}</option>
            </select>
          )}
          <button
            className="w-btn"
            type="button"
            data-testid={`${scope}-${target.paused ? 'resume' : 'pause'}`}
            disabled={busy}
            onClick={() =>
              save(target.paused ? { action: 'resume' } : { action: 'pause', minutes: minutes || undefined })
            }
          >
            {target.paused ? t('恢复', 'Resume') : t('暂停', 'Pause')} {label}
          </button>
          {target.paused && target.pausedUntil && !target.pausedUntil.startsWith('9999') && (
            <small>{time(target.pausedUntil)}</small>
          )}
          {scope !== 'runner' && (
            <button
              type="button"
              className="w-btn"
              data-testid={`${scope}-detach`}
              disabled={busy}
              onClick={() => {
                if (
                  confirm(
                    t(
                      `等待 ${runs} 个执行结束后解除${label}？不会删除本机文件。`,
                      `Detach ${label} after ${runs} runs finish? Local files will not be deleted.`,
                    ),
                  )
                )
                  save({ action: 'detach' })
              }}
            >
              {t('等待解除', 'Drain & detach')}
            </button>
          )}
        </>
      )}
      {scope !== 'runner' && (
        <button
          type="button"
          className="w-btn danger"
          data-testid={`${scope}-stop`}
          disabled={busy}
          onClick={() => {
            if (
              confirm(
                t(
                  `立即解除${label}？影响 ${runs} 个执行。撤权不代表本地进程已停止。`,
                  `Detach ${label} now? Affects ${runs} runs. Revoking access does not confirm local processes stopped.`,
                ),
              )
            )
              save({ action: 'stop' })
          }}
        >
          {t('立即解除', 'Detach now')}
        </button>
      )}
    </div>
  )
}
