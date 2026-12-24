import { failure } from '../../../../packages/operations/index.ts'
import type { ClientError } from '../../../../packages/sdk/index.ts'
import { useText } from '../ui.tsx'

export default function RecoveryHint({ error, refresh }: { error: ClientError; refresh: () => void }) {
  const t = useText()
  const { recovery } = failure(error).error
  const advice: Record<string, string> = {
    authenticate: t('会话已过期，请重新登录。', 'Your session expired. Sign in again.'),
    check_version: t('检查工作空间升级状态和客户端版本。', 'Check the workspace upgrade and client version.'),
    stop: t(
      '执行权已失效。请停止操作并查看当前结果。',
      'Stop and review the current result. The lease is no longer valid.',
    ),
    request_permission: t('请向管理员申请所需权限。', 'Ask an admin for access.'),
    request_decision: t('请先处理阻塞或申请决策。', 'Resolve blockers or request a decision first.'),
    choose_other_work: t('工作归属已变更，请查看当前负责人。', 'The assignment changed. Check the current owner.'),
    refresh: t('请刷新并核对最新状态后再操作。', 'Refresh and check the latest state before acting.'),
    check_target: t('检查目标是否仍可访问。', 'Check that the target is still available.'),
    correct_input: t('请检查输入后重新提交。', 'Check your input before submitting again.'),
    retry: t('连接异常，请先刷新核对结果，避免重复提交。', 'Refresh to check the result before resubmitting.'),
  }
  return (
    <>
      <span data-testid="recovery-hint" data-recovery={recovery}>
        {advice[recovery] ?? advice.refresh}
      </span>
      {recovery === 'authenticate' ? (
        <button type="button" className="w-btn" onClick={() => location.reload()}>
          {t('重新登录', 'Sign in')}
        </button>
      ) : (
        recovery !== 'correct_input' && (
          <button type="button" className="w-btn" data-testid="recovery-refresh" onClick={refresh}>
            {t('刷新', 'Refresh')}
          </button>
        )
      )}
    </>
  )
}
