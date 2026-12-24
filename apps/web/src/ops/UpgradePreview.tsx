import { Bot, RefreshCw, ShieldCheck } from 'lucide-react'
import { useState } from 'react'
import { ClientError, type UpgradePlan } from '../../../../packages/sdk/index.ts'
import { Badge, useOps } from './shared.tsx'

type Preview =
  | { phase: 'closed' | 'loading' | 'stale' | 'denied' | 'unsupported' | 'error' }
  | { phase: 'loaded' | 'verifying' | 'verified'; plan: UpgradePlan }

export function UpgradePreview() {
  const { client, t } = useOps()
  const [preview, setPreview] = useState<Preview>({ phase: 'closed' })
  const { phase } = preview
  const busy = phase === 'loading' || phase === 'verifying'
  const open = phase !== 'closed'

  async function load(current?: UpgradePlan) {
    setPreview(current ? { phase: 'verifying', plan: current } : { phase: 'loading' })
    try {
      const plan = current ? await client.verifyUpgradePlan(current.planId) : await client.upgradePlan()
      setPreview({ phase: current ? 'verified' : 'loaded', plan })
    } catch (error) {
      if (error instanceof ClientError) {
        if (error.code === 'UPGRADE_PLAN_STALE') return setPreview({ phase: 'stale' })
        if (error.code === 'API_VERSION_UNSUPPORTED') return setPreview({ phase: 'unsupported' })
        if (error.status === 401 || error.status === 403) return setPreview({ phase: 'denied' })
      }
      setPreview({ phase: 'error' })
    }
  }

  return (
    <section className="o-card o-stack" aria-busy={busy}>
      <div className="o-row">
        <Bot size={19} />
        <div className="o-upgrade-title">
          <h2>{t('Bot 身份升级', 'Bot identity upgrade')}</h2>
          <p>{t('仅预览当前工作空间，不更改数据。', 'Read-only preview for this workspace. No data will change.')}</p>
        </div>
        {open && (
          <button type="button" data-testid="upgrade-refresh" disabled={busy} onClick={() => void load()}>
            <RefreshCw size={14} />
            {t('刷新预览', 'Refresh preview')}
          </button>
        )}
        <button
          type="button"
          data-testid="upgrade-open"
          aria-expanded={open}
          disabled={busy}
          onClick={() => (open ? setPreview({ phase: 'closed' }) : void load())}
        >
          {open ? t('收起', 'Close') : t('预览升级', 'Preview upgrade')}
        </button>
      </div>
      {phase === 'loading' && <p role="status">{t('正在检查身份…', 'Checking identities…')}</p>}
      {phase === 'stale' && (
        <div role="alert" className="o-alert" data-testid="upgrade-stale">
          {t(
            '工作空间数据已变化，计划已过期。请刷新预览后重新核验。',
            'This plan is stale. Refresh the preview and verify the new plan.',
          )}
        </div>
      )}
      {phase === 'denied' && (
        <div role="alert" className="o-alert">
          {t('请使用有权访问全部项目的空间管理员账号。', 'Use a workspace admin account with access to every project.')}
        </div>
      )}
      {phase === 'unsupported' && (
        <div role="alert" className="o-alert">
          {t(
            '请将服务端升级至支持 Bot 升级预览的 v2 版本。',
            'Update the server to a v2 release with Bot upgrade preview.',
          )}
        </div>
      )}
      {phase === 'error' && (
        <div role="alert" className="o-alert">
          {t('无法读取升级计划，请刷新预览重试。', 'Could not read the plan. Refresh the preview to retry.')}
        </div>
      )}
      {'plan' in preview && (
        <div className="o-stack" data-testid="upgrade-preview">
          <div className="o-row">
            <Badge
              value={preview.plan.status}
              label={
                preview.plan.status === 'blocked' ? t('升级受阻', 'Blocked') : t('未发现阻断项', 'No blockers found')
              }
            />
            <span>
              {t('计划', 'Plan')} <code data-testid="upgrade-plan-id">{preview.plan.planId}</code>
            </span>
            <span className="o-grow" />
            {phase === 'verified' && (
              <span role="status" data-testid="upgrade-verified">
                {t('已核验，计划未变', 'Verified. Plan unchanged.')}
              </span>
            )}
            <button type="button" data-testid="upgrade-verify" disabled={busy} onClick={() => void load(preview.plan)}>
              <ShieldCheck size={15} />
              {phase === 'verifying' ? t('正在核验…', 'Verifying…') : t('核验计划', 'Verify plan')}
            </button>
          </div>
          <PlanDetails plan={preview.plan} />
        </div>
      )}
    </section>
  )
}

function PlanDetails({ plan }: { plan: UpgradePlan }) {
  const { t } = useOps()
  const actions = {
    preserve: t('保留 ID', 'Keep ID'),
    split: t('按空间拆分', 'Split by workspace'),
    system: t('区分系统职责', 'Separate system duties'),
    review: t('人工核对', 'Manual review'),
  }
  const findings: Record<UpgradePlan['findings'][number]['code'], string> = {
    MISSING_PROFILE: t('补全 Agent 资料', 'Complete missing Agent profiles'),
    ORPHAN_REFERENCE: t('核对孤立引用', 'Resolve orphaned references'),
    MISSING_MAINTAINER: t('补充维护者', 'Assign missing maintainers'),
    PRIVILEGED_ROLE: t('核对高权限角色', 'Review privileged roles'),
    ROTATE_CREDENTIALS: t('轮换旧凭证', 'Rotate legacy credentials'),
    REVIEW_BINDINGS: t('重新验证绑定', 'Revalidate bindings'),
    DISPATCH_LEASES: t('核对未释放的派发租约', 'Review outstanding dispatch leases'),
    ACTIVE_RUNS: t('核对在途执行', 'Review active runs'),
    SYSTEM_IDENTITY: t('区分系统身份职责', 'Separate system identity duties'),
    SPLIT_IDENTITY: t('按空间拆分身份', 'Split identities by workspace'),
  }
  const { totals } = plan
  return (
    <>
      <div className="o-upgrade-totals">
        {[
          [t('旧 Agent', 'Legacy Agents'), totals.legacyAgents],
          [t('目标 Bot', 'Target Bots'), totals.targetBots],
          [t('拆分身份', 'Split identities'), totals.splitIdentities],
          [t('凭证', 'Credentials'), totals.credentials],
          [t('绑定', 'Bindings'), totals.bindings],
          [t('在途执行', 'Active runs'), totals.activeRuns],
        ].map(([label, count]) => (
          <div key={label}>
            <p>{label}</p>
            <strong>{count}</strong>
          </div>
        ))}
      </div>
      <div className="o-grid">
        <div>
          <h3>{t('检查结果', 'Findings')}</h3>
          {!plan.findings.length && <p>{t('未发现问题', 'No findings')}</p>}
          {plan.findings.map(({ code, severity, count }) => (
            <div className="o-line o-row" key={code}>
              <Badge value={severity} label={severity === 'blocker' ? t('阻断', 'Blocker') : t('警告', 'Warning')} />
              {findings[code]}
              <strong className="o-upgrade-count">{count}</strong>
            </div>
          ))}
        </div>
        <div>
          <h3>{t('身份映射', 'Identity mapping')}</h3>
          {!plan.identities.length && <p>{t('没有旧身份', 'No legacy identities')}</p>}
          {plan.identities.map(({ actorId, name, action, state }) => (
            <div className="o-line o-row" key={actorId}>
              <strong title={actorId}>{name || actorId}</strong>
              <Badge value={state} />
              <span className="o-grow" />
              {actions[action]}
            </div>
          ))}
        </div>
      </div>
    </>
  )
}
