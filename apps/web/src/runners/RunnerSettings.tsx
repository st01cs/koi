import { useQuery } from '@tanstack/react-query'
import { ChevronDown, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import type { Page, Project } from '../../../../packages/sdk/index.ts'
import { idempotencyKey } from '../idempotency.ts'
import { Notice, type Scope, useAction, useGet, useText } from '../ui.tsx'
import {
  type Actions,
  Connect,
  Lifecycle,
  PairCommand,
  type Pairing,
  RunnerLabel,
  time,
  useProfileStatus,
} from './controls.tsx'
import type { GrantRequest, Runner } from './model.ts'

type Props = Pick<Scope, 'actor' | 'client' | 'actors'>
export default function RunnerSettings({ actor, actors, client }: Props) {
  const t = useText()
  const devices = useQuery({
    queryKey: [client.workspace, actor.id, '/devices'],
    queryFn: () => client.get<{ items: Runner[] }>('/devices'),
    refetchInterval: 10000,
  })
  const reload = () => void devices.refetch()
  const items = devices.data?.items
  const admin = actor.type === 'human' && ['admin', 'owner'].includes(actor.role)
  return (
    <section data-testid="runner-list" className="w-stack r-page">
      <div className="w-row wrap">
        <h2 className="w-grow">Runner</h2>
        <button className="w-btn" type="button" onClick={reload}>
          <RefreshCw size={14} />
          {t('刷新', 'Refresh')}
        </button>
      </div>
      <Notice error={devices.error} retry={reload} />
      {items && (
        <>
          {actor.type === 'human' && actor.role !== 'viewer' && (
            <Connect {...{ client, reload, devices: items, admin }} />
          )}
          {!items.length && (
            <p className="r-note">
              {t(
                '连接设备后，可在 Bot 的 Agent 页接入本机工具。',
                'Connect a device, then add a local tool on the Bot’s Agent tab.',
              )}
            </p>
          )}
          {items.map((d) => (
            <DeviceRow key={d.id} {...{ d, client, reload, admin, actors }} />
          ))}
          <small>
            {t(
              '保留策略：接入诊断日志 30 天，安全审计至少 180 天。',
              'Retention policy: onboarding diagnostics 30 days, security audit at least 180 days.',
            )}
          </small>
        </>
      )}
    </section>
  )
}
function DeviceRow({
  d,
  client,
  reload,
  admin,
  actors,
}: Actions & { d: Runner; admin: boolean; actors: Props['actors'] }) {
  const t = useText(),
    action = useAction()
  const [pair, setPair] = useState<Pairing>()
  const path = `/devices/${d.id}`
  function save(body: object) {
    void action.run(async () => {
      const result = await client.v2<Partial<Pairing>>('PATCH', path, body, idempotencyKey())
      if (result.pairCode && result.pairUntil)
        setPair({ id: d.id, pairCode: result.pairCode, pairUntil: result.pairUntil })
      reload()
    })
  }
  const report = d.report
  const manage = d.owned || admin
  const states = useProfileStatus()
  const owner = actors.find((a) => a.id === d.ownerId)?.name
  return (
    <details className="r-card" data-testid={`runner-row-${d.id}`}>
      <summary data-testid="runner-details" className="r-summary">
        <RunnerLabel d={d} />
        <span>
          {owner ?? (d.owned ? t('我', 'Me') : t('其他成员', 'Another member'))}
          {manage && (
            <small>
              {d.bots.length} Bot · {d.activeRuns} {t('执行中', 'running')}
            </small>
          )}
        </span>
        <ChevronDown size={16} />
      </summary>
      <div className="r-body w-stack">
        <div className="r-fields">
          <div>
            <h3>{t('概览', 'Overview')}</h3>
            {report?.runnerVersion ?? '—'} · {d.purpose} · T{d.trust}
            <small>
              {t('最近连接', 'Last seen')} {time(d.lastSeen)}
            </small>
          </div>
          {manage && (
            <>
              <div>
                <h3>{t('执行记录', 'Execution')}</h3>
                {d.activeRuns} / {d.slots} {t('正在执行', 'running')}
                <small>
                  {report?.accepting ? t('允许接单', 'Accepting work') : t('未确认接单', 'Not accepting work')}
                </small>
              </div>
              <div>
                <h3>{t('关联 Bot', 'Linked Bots')}</h3>
                {d.bots.map((b) => b.name).join(' · ') || '—'}
              </div>
            </>
          )}
          <div>
            <h3>{t('工作环境', 'Environment')}</h3>
            {report?.modes.join(' · ') || '—'}
            {d.owned && <small>{report?.repositories?.join(' · ')}</small>}
          </div>
        </div>
        <div>
          <h3>Agent · {t('发现结果', 'Discovery')}</h3>
          {report?.profiles?.map((p) => (
            <p key={p.key}>
              {p.name} · {p.engine} {p.version} ·{' '}
              {p.auth === 'local' ? t('本机登录', 'Local sign-in') : t('本机密钥', 'Local API key')} ·{' '}
              {p.model ?? t('本机默认', 'Local default')} · {states[p.status]}
            </p>
          ))}
          <small>
            {t('上次检查', 'Last scan')} {time(report?.scannedAt)}{' '}
            {d.scanRequested && t(' · 等待扫描', ' · Scan requested')}
          </small>
        </div>
        <div>
          <h3>{t('诊断', 'Diagnostics')}</h3>
          {report?.isolated
            ? t('已上报隔离能力', 'Isolation reported')
            : t('尚未确认隔离能力，请检查本机环境。', 'Verify local isolation support.')}
          {report?.paused && <p>{t('本机暂停只能在设备上解除。', 'Resume local work on the device itself.')}</p>}
          {!d.online && (
            <p>
              {t(
                '请检查设备网络及 Runner 服务。离线状态无法确认进程已停止。',
                'Check network and service status. Process termination cannot be verified offline.',
              )}
            </p>
          )}
        </div>
        {!d.revoked && manage && (
          <>
            {!!d.grants?.length && (
              <details className="r-note">
                <summary data-testid="runner-grants">
                  {t('逐项撤销授权', 'Revoke individual grants')} · {d.grants.length}
                </summary>
                {d.grants.map((g) => (
                  <div key={g.agentId} className="w-stack r-body">
                    <strong>
                      {actors.find((a) => a.id === g.botId)?.name ?? 'Bot'} · {g.name} · {g.profile}
                    </strong>
                    <div className="w-row wrap">
                      {(['background', 'project', 'account', 'device'] as const).map((revoke) => {
                        if (revoke !== 'device' && !g[revoke]) return null
                        const label = {
                          background: t('关闭后台调用', 'Disable background'),
                          account: t('撤销账号', 'Revoke account'),
                          project: t('撤销项目', 'Revoke project'),
                          device: t('解除此 Agent', 'Detach Agent'),
                        }[revoke]
                        return (
                          <button
                            data-testid={'runner-withdraw-' + revoke}
                            key={revoke}
                            disabled={action.busy}
                            className="w-btn danger"
                            type="button"
                            onClick={() => {
                              if (
                                !confirm(
                                  `${g.name} · ${label}？ ` +
                                    t(
                                      '立即撤权，正在执行的工作可能中断。恢复需重新授权。',
                                      'Work may be interrupted. Restoring access requires new authorization.',
                                    ),
                                )
                              )
                                return
                              void action.run(async () => {
                                await client.v2(
                                  'PATCH',
                                  `${path}/agents/${g.agentId}/grants`,
                                  { revoke },
                                  idempotencyKey(),
                                )
                                reload()
                              })
                            }}
                          >
                            {label}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                ))}
              </details>
            )}
            <Lifecycle scope="runner" target={d} runs={d.activeRuns} save={save} busy={action.busy} />
            {d.owned && (
              <form
                className="w-row wrap"
                onSubmit={(e) => {
                  e.preventDefault()
                  save({ action: 'rename', name: new FormData(e.currentTarget).get('name') })
                }}
              >
                <input
                  name="name"
                  key={d.name}
                  aria-label={t('设备名称', 'Device name')}
                  maxLength={100}
                  defaultValue={d.name}
                  required
                />
                <button className="w-btn" type="submit" disabled={action.busy}>
                  {t('重命名', 'Rename')}
                </button>
                <button
                  className="w-btn"
                  data-testid="runner-scan"
                  type="button"
                  disabled={action.busy || !d.online}
                  onClick={() => save({ action: 'scan' })}
                >
                  {t('重新扫描', 'Rescan')}
                </button>
              </form>
            )}
            <h3>{t('权限与安全', 'Permissions & security')}</h3>
            <div data-testid="runner-requests" className="w-stack">
              {d.requests.map((r) => (
                <Approval key={r.id} {...{ r, client, reload, actors, admin, owned: d.owned }} />
              ))}
            </div>
            <small>
              {t('凭证有效期至', 'Credential expires')} {time(d.validUntil)} ·{' '}
              {t(
                '换机请连接新 Runner，重新授权后再撤销旧设备。',
                'For replacements, connect and authorize a new Runner before revoking this one.',
              )}
            </small>
            <div className="w-row wrap">
              {d.owned && (
                <button
                  type="button"
                  className="w-btn"
                  data-testid="runner-rotate"
                  disabled={action.busy}
                  onClick={() => {
                    if (
                      confirm(
                        t(
                          '原机重新配对会使旧凭证立即失效。继续？',
                          'Re-pair this device and immediately invalidate its old credential?',
                        ),
                      )
                    )
                      save({ action: 'rotate' })
                  }}
                >
                  {t('原机重新配对', 'Re-pair device')}
                </button>
              )}
              <button
                className="w-btn danger"
                type="button"
                data-testid="runner-revoke"
                disabled={action.busy}
                onClick={() => {
                  if (
                    confirm(
                      t(
                        `撤销此空间的访问权？影响 ${d.bots.length} 个 Bot、${d.activeRuns} 个执行。本地停止需另行确认。`,
                        `Revoke workspace access for ${d.bots.length} Bots and ${d.activeRuns} runs? Check local processes separately.`,
                      ),
                    )
                  )
                    save({ action: 'revoke' })
                }}
              >
                {t('撤销访问', 'Revoke access')}
              </button>
            </div>
            {pair && !d.paired && <PairCommand client={client} pair={pair} />}
          </>
        )}
        <Notice error={action.error} retry={reload} />
      </div>
    </details>
  )
}
function Approval({
  r,
  client,
  reload,
  actors,
  owned,
  admin,
}: Actions & { r: GrantRequest; actors: Props['actors']; owned: boolean; admin: boolean }) {
  const t = useText(),
    action = useAction()
  const projects = useGet<Page<Project>>(client, r.scope.projectId ? '/projects' : '')
  const project = projects.data?.items.find((p) => p.id === r.scope.projectId)
  const bot = actors.find((a) => a.id === r.botId)
  const expired = Date.parse(r.expiresAt) <= Date.now()
  const labels: Record<string, string> = {
    device: t('设备', 'Device'),
    account: t('账号', 'Account'),
    project: t('项目', 'Project'),
  }
  const missing = r.required.filter((g) => !r.grants.includes(g))
  const allowed = missing.filter((g) => (g === 'project' ? admin : owned))
  function decide(value: 'approve' | 'deny', grants?: string[]) {
    void action.run(async () => {
      await client.v2('PATCH', `/devices/${r.runnerId}/requests/${r.id}`, { action: value, grants }, idempotencyKey())
      reload()
    })
  }
  return (
    <div className="r-note w-stack">
      <strong>
        {bot?.name ?? t('不可见的 Bot', 'Unavailable Bot')} · {r.name} · {r.profile}
      </strong>
      <div>
        {r.scope.projectId ? (project?.name ?? t('项目不可见', 'Project unavailable')) : t('无项目', 'No project')} ·{' '}
        {r.scope.repository ?? t('临时目录', 'Scratch folder')} ·{' '}
        {r.scope.directWrite ? t('直接写入原目录', 'Direct checkout writes') : t('隔离环境', 'Isolated')}
        <small>
          {r.scope.model ?? r.scope.policy} ·{' '}
          {r.scope.background
            ? `${t('后台上限', 'Background limit')} ${r.scope.dailyRuns ?? 20} ${t('次/天', 'runs/day')}`
            : t('不允许后台调用', 'No background access')}
        </small>
      </div>
      <p>
        {expired ? t('已过期', 'Expired') : r.status === 'approved' ? t('已批准', 'Approved') : t('待审批', 'Pending')}{' '}
        · {time(r.expiresAt)} · {missing.map((g) => labels[g]).join(' / ')}
      </p>
      {r.status === 'pending' && !expired && allowed.length > 0 && (
        <div className="w-row wrap">
          {allowed.map((g) => (
            <button
              type="button"
              className="w-btn"
              data-testid={`grant-${g}`}
              disabled={action.busy || !bot || (g === 'project' && !project)}
              key={g}
              onClick={() => {
                if (confirm(t(`允许 ${r.name} 使用${labels[g]}？`, `Grant ${r.name} access to ${labels[g]}?`)))
                  decide('approve', [g])
              }}
            >
              {t('批准', 'Approve')} · {labels[g]}
            </button>
          ))}
          <button type="button" className="w-btn danger" disabled={action.busy} onClick={() => decide('deny')}>
            {t('拒绝', 'Deny')}
          </button>
        </div>
      )}
      <Notice error={action.error} />
    </div>
  )
}
