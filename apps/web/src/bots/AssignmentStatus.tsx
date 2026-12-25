import { useQuery } from '@tanstack/react-query'
import type { AssignmentStatus as Status } from '../../../../packages/operations/activity.ts'
import type { Issue } from '../../../../packages/sdk/index.ts'
import { Notice, useScope, useText } from '../ui.tsx'
import { routingReasons } from './routingReasons.ts'

export function AssignmentStatus({
  issue,
  rework = false,
}: {
  rework?: boolean
  issue: Pick<Issue, 'id' | 'version' | 'assigneeId' | 'assignment'>
}) {
  const { client, actors } = useScope()
  const t = useText()
  const bot =
    client.version === 'v2' &&
    (issue.assignment === 'pending' || (issue.assignment === 'accepted' && rework)) &&
    actors.find((a) => a.id === issue.assigneeId && a.type === 'bot')
  const path = `/issues/${issue.id}/assignment-status`
  const { data, error, refetch } = useQuery({
    queryKey: [client.workspace, path, issue.assigneeId, issue.version],
    queryFn: () => client.v2<Status>('GET', path),
    enabled: !!bot,
    refetchInterval: bot ? 3000 : false,
    gcTime: 0,
    staleTime: 0,
  })
  if (!bot) return null
  if (error) return <Notice error={error} retry={refetch} />
  if (!data || data.status === 'idle' || data.botId !== bot.id) return null
  const reasons: Record<string, string> = {
    ...routingReasons(t),
    ASSIGN_ONLY: t('仅分配，未请求开始。', 'Assigned only. No start requested.'),
    TOO_EARLY: t('等待计划开始时间。', 'Waiting for the scheduled start time.'),
    NOT_READY: t('工作项尚未就绪，请检查阻塞和前置条件。', 'Issue not ready. Check blockers and prerequisites.'),
    ACTIVITY_DENIED: t(
      '未获自主活动授权，请核对项目策略和权限。',
      'Activity denied. Review project policy and permissions.',
    ),
    AWAITING_PICKUP: t('等待 Runner 领取，尚未开始执行。', 'Waiting for Runner pickup. No run has started.'),
    CHECKING: t('正在检查接单条件。', 'Checking assignment requirements.'),
    MANUAL_DISPATCH: t('已有手动调度，暂不自动执行。', 'A manual dispatch is pending. Automatic execution is on hold.'),
  }
  const reason = data.reason ?? (data.status === 'queued' ? 'AWAITING_PICKUP' : 'CHECKING')
  const known = Object.hasOwn(reasons, reason)
  return (
    <div
      role="status"
      className="w-thread-result"
      data-testid="assignment-status"
      data-reason={known ? reason : undefined}
    >
      <div className="w-row wrap w-result-meta">
        <strong>
          {bot.name}
          {rework && t(' · 返工', ' · Rework')}
        </strong>
        <span>{data.status === 'queued' ? t('已排队', 'Queued') : t('等待中', 'Waiting')}</span>
        {known && <code>{reason}</code>}
      </div>
      <p>{known ? reasons[reason] : t('请查看 Bot 的执行状态。', 'Check the Bot’s execution status.')}</p>
    </div>
  )
}
