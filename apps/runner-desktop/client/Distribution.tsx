import { useCallback, useEffect, useRef, useState } from 'react'
import type { DistributionAction, DistributionView } from '../../runner/desktop-distribution.ts'

const actions = {
  install: ['安装', 'Install'],
  update: ['检查离线更新', 'Check offline update'],
  rollback: ['回滚程序', 'Roll back app'],
  repair: ['修复', 'Repair'],
  takeover: ['接管旧版', 'Take over legacy'],
  disconnect: ['卸载并断开（默认）', 'Uninstall and disconnect (default)'],
  remove: ['仅移除应用与服务', 'Remove app and service only'],
  service: ['仅移除服务', 'Remove service only'],
  cleanup: ['清理托管数据', 'Clean managed data'],
  resetIdentity: ['重置身份', 'Reset identity'],
  resetAll: ['全部重置', 'Reset all'],
} as const satisfies Record<DistributionAction, readonly [string, string]>
const reasons = {
  unavailable: ['无法读取离线包或清单。', 'Offline package or manifest unavailable.'],
  unknown: ['历史不完整或任务状态未知，需核对。', 'History incomplete or task status unknown. Review required.'],
  authentication: ['需要系统验证，开发版不支持。', 'System authentication required. Unavailable in development.'],
  protected: ['禁止清理未核实的托管路径。', 'Unverified managed paths cannot be cleaned.'],
  busy: ['等待任务完成，不强制终止。', 'Wait for active work. Do not force quit.'],
  handoff: ['成果交接未核实，请先导出或交接。', 'Result handoff unverified. Export or hand off results first.'],
  temporary: [
    '先核实应用位置，移至应用程序目录后再更新。',
    'Check the app location. Move to Applications before updating.',
  ],
  signature: ['缺少可信发行者或签名无效。', 'Missing trusted publisher or invalid signature.'],
  legacy: [
    '需验证身份、工作区和历史兼容性，停止旧进程并备份原件。禁止转换旧绑定及权限。',
    'Verify identity, workspace and history compatibility. Stop the old manager and back up originals. Never import bindings or permissions.',
  ],
  absent: ['未发现旧版目录。', 'No legacy directory found.'],
  incompatible: ['版本、回滚记录或兼容性检查失败。', 'Build, rollback record or compatibility check failed.'],
  damaged: ['应用组件不完整，需检查修复。', 'App components incomplete. Review repair options.'],
  unsafe: ['路径或清单不安全。', 'Unsafe path or manifest.'],
  integrity: ['包大小或摘要不匹配。', 'Package size or digest mismatch.'],
} as const satisfies Record<DistributionView['blockers'][number], readonly [string, string]>
const legacyLabels = {
  session: ['发现会话文件，未读取', 'Session file present, not opened'],
  directory: ['发现数据目录', 'Data directory found'],
  absent: ['未发现', 'Not found'],
  unknown: ['未核实', 'Unverified'],
}
type Props = { zh: boolean; call: (input: unknown) => Promise<unknown> }
export function Distribution({ zh, call }: Props) {
  const i = zh ? 0 : 1
  const [view, setView] = useState<DistributionView>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const invoke = useRef(call)
  invoke.current = call
  const run = useCallback(async (action: string) => {
    setBusy(true)
    try {
      const result = (await invoke.current({ action })) as DistributionView
      if (!result?.info || result.planningOnly !== true) throw Error()
      setView(result)
      setFailed(false)
    } catch {
      setView(undefined)
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }, [])
  useEffect(() => {
    void run('status')
  }, [run])
  const info = view?.info
  return (
    <section aria-busy={busy}>
      <div className="rd-line">
        <h2>{zh ? '安装与更新' : 'Installation and updates'}</h2>
        <button type="button" disabled={busy} onClick={() => run('status')}>
          {zh ? '刷新' : 'Refresh'}
        </button>
      </div>
      <p>
        {zh
          ? '开发版 · 仅检查和预览，不安装、停用服务或删除数据。'
          : 'Development · Read-only checks and plans. No installation, service changes or data removal.'}
      </p>
      {info && (
        <>
          <p>
            {zh ? '版本' : 'Version'} {info.version ?? '—'} · {zh ? '构建' : 'Build'} {info.build ?? '—'} ·{' '}
            {info.temporary
              ? zh
                ? '位置未核实或不在应用程序目录'
                : 'Unknown location or outside Applications'
              : zh
                ? '应用程序目录'
                : 'Applications'}
          </p>
          {info.missing.length > 0 && (
            <p>
              {zh ? '未核实组件' : 'Unverified components'} · {info.missing.join(', ')}
            </p>
          )}
          <p>
            {zh ? '连接 / 活跃任务 / 状态未知' : 'Connections / active tasks / uncertain tasks'} ·{' '}
            {info.connections ?? '—'} / {info.active ?? '—'} / {info.uncertain ?? '—'}{' '}
            {info.truncated && (zh ? '（最近 100 条）' : '(last 100 runs)')}
          </p>
          <p>
            {zh ? '旧版' : 'Legacy'} · {legacyLabels[info.legacy][i]}
          </p>
          {!info.trustedPublisher && <p>{reasons.signature[i]}</p>}
          <h3>{zh ? '预览方案' : 'Preview a plan'}</h3>
          <div className="rd-actions">
            {(Object.keys(actions) as DistributionAction[]).map((a) => (
              <button type="button" key={a} aria-pressed={a === view.action} disabled={busy} onClick={() => run(a)}>
                {actions[a][i]}
              </button>
            ))}
          </div>
        </>
      )}
      <div role="status">
        {failed && (zh ? '无法读取安装信息，请刷新。' : 'Installation inventory unavailable. Refresh to retry.')}
        {view?.action && (
          <>
            <h3>
              {zh ? '方案' : 'Plan'} · {actions[view.action][i]}
            </h3>
            {view.verifiedBuild !== null && (
              <p>
                {zh ? '已验证离线包签名及摘要，构建' : 'Offline package signature and digest verified for build'}{' '}
                {view.verifiedBuild}
              </p>
            )}
            {view.action === 'disconnect' && (
              <p>{zh ? '计划断开连接并清除本产品凭证。' : 'Would disconnect and clear product credentials.'}</p>
            )}
            {view.action === 'remove' && <p>{zh ? '保留连接与凭证。' : 'Would retain connections and credentials.'}</p>}
            {view.action === 'rollback' && (
              <p>{zh ? '只检查程序回滚，不回退数据。' : 'App rollback only. No data rollback.'}</p>
            )}
            <ul>
              {view.blockers.map((reason) => (
                <li key={reason}>{reasons[reason][i]}</li>
              ))}
            </ul>
            <p>
              {zh
                ? '执行前必须核实残留进程、成果、备份及恢复能力。保留原始仓库、成果、第三方设置和凭证。'
                : 'Before any change, verify remaining processes, results, backups and recovery. Preserve original repositories, results, third-party settings and credentials.'}
            </p>
          </>
        )}
      </div>
    </section>
  )
}
