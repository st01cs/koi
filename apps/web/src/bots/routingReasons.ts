import type { useText } from '../ui.tsx'

export function backgroundGuidance(t: ReturnType<typeof useText>) {
  return t(
    '平台每日上限与本机后台额度分开设置。请在 Runner 桌面端的 Agents 页核对后台批准、资源策略和本机额度（默认 0 次/天）。使用独立 CLI 时，请在本机运行 koi-runner approve 核对授权。',
    'The platform daily limit is separate from the local background quota. On the Agents page in Runner desktop, check background approval, resource policy and local quota. The desktop quota defaults to 0 runs/day. For the standalone CLI, run koi-runner approve locally to review access.',
  )
}

export function routingReasons(t: ReturnType<typeof useText>): Record<string, string> {
  return {
    AGENT_DISABLED: t('启用 Agent。', 'Enable an Agent.'),
    CONNECTION_UNAVAILABLE: t('检查模型连接。', 'Check the model connection.'),
    NO_BINDING: t('检查 Agent 的工作环境与项目授权。', 'Check the Agent environment and project access.'),
    BINDING_UNAVAILABLE: t('核对项目和绑定范围。', 'Check the project and binding scope.'),
    REWORK_UNSUPPORTED: t(
      '更新 koi-runner 至 1.3.0 或更高版本后恢复返工。',
      'Update koi-runner to 1.3.0 or later to resume rework.',
    ),
    DEVICE_OFFLINE: t('Runner 离线，请重新连接。', 'Runner offline. Reconnect the Runner.'),
    DEVICE_REFUSED: t('检查本机批准和接单状态。', 'Check local approval and whether the Runner accepts work.'),
    ISOLATION_REQUIRED: t('检查设备隔离与信任等级。', 'Check device isolation and trust.'),
    ENVIRONMENT_MISMATCH: t('核对引擎、模式和工具。', 'Check engine, mode and tools.'),
    CAPABILITY_REQUIRED: t(
      '缺少工作项所需的能力，请检查 Bot 和 Agent。',
      'Missing a required capability. Check the Bot and Agent.',
    ),
    NOT_ASSIGNEE: t('请核对工作项的当前负责人。', 'Check the current assignee.'),
    DISPATCH_UNAVAILABLE: t('暂时无法调度，请检查执行状态。', 'Dispatch unavailable. Check the execution status.'),
    EXECUTION_STOPPED: t('执行已停止，请检查执行策略。', 'Execution stopped. Check the execution policy.'),
    REQUIRED_MISMATCH: t('没有匹配指定要求的 Agent。', 'No Agent matches the required configuration.'),
    BUDGET_EXHAUSTED: t('预算已用完，请核对每日限额。', 'Budget exhausted. Review the daily limit.'),
    AT_CAPACITY: t('执行槽位已满，等待空闲槽位。', 'All slots are busy. Waiting for a free slot.'),
    BOT_UNAVAILABLE: t('请先检查 Bot 状态。', 'Check the Bot state.'),
    NO_CONFIGURATION: t(
      '暂无执行配置，请在 Bot 的 Agent 页添加。',
      'No execution configuration. Add an Agent to this Bot.',
    ),
    BACKGROUND_PLATFORM_DISABLED: t(
      '平台未开启后台执行。请同时拥有该 Runner 的管理员在 Bot 的 Agents 页展开对应 Agent，开启后台执行，然后在 Runner Desktop 重新批准并核对本机额度。',
      'Platform background runs are off. An admin who owns the Runner must expand the Agent on the Bot’s Agents tab and select Enable background runs, then approve again and check the local quota in Runner Desktop.',
    ),
    BACKGROUND_DENIED: `${t('后台执行条件未满足。请核对平台是否开启后台执行和 Runner 最近一次心跳。', 'Background execution unavailable. Check the platform setting and the latest Runner heartbeat.')} ${backgroundGuidance(t)}`,
    BACKGROUND_PERMISSION_REQUIRED: t(
      'Runner 未批准后台执行。请在桌面端 Agents 页核对账号并补充后台授权。',
      'Background permission missing. Review the account in Runner desktop under Agents and approve background execution.',
    ),
    BACKGROUND_QUOTA_ZERO: t(
      '本机后台额度为 0。请在 Runner 桌面端 Agents 页核对账号并设置每日次数。',
      'Local background quota is zero. Review the account and set a daily limit in Runner desktop under Agents.',
    ),
    BACKGROUND_QUOTA_EXHAUSTED: t(
      '本机账号今日后台额度已用尽。可等待次日重置或在 Agents 页调整。',
      'Local background quota exhausted. Wait for the daily reset or adjust the limit under Agents.',
    ),
    BACKGROUND_RESOURCE_BLOCKED: t(
      '本机资源策略暂停后台执行。请在 Runner 的「资源与策略」查看原因，恢复后自动重试。',
      'Local resource policy is blocking background work. Check Resources and policies in Runner. Retry is automatic.',
    ),
    DETACHED: t('Agent 已解除关联，请重新接入。', 'Agent detached. Connect an Agent again.'),
    DRAINING: t('Agent 即将解除关联，暂不接收新工作。', 'Agent draining. It cannot take new work.'),
    PAUSED: t('接单已暂停，请检查 Agent 和 Runner。', 'Work paused. Check the Agent and Runner.'),
    PROFILE_MISSING: t('请在设备上恢复工具并重新扫描。', 'Restore the tool on the device and rescan.'),
    PROFILE_CHANGED: t(
      '本机配置已变更，请重新核对账号和授权。',
      'Local profile changed. Review the account and permissions.',
    ),
    ACCOUNT_UNAVAILABLE: t('在设备上登录后重新扫描。', 'Sign in on the device, then rescan.'),
    LOCAL_APPROVAL_REQUIRED: t('请设备所有者在本机批准 Agent。', 'Ask the Runner owner to approve the Agent locally.'),
    HOME_CONFLICT: t('请先处理 Bot Home 同步冲突。', 'Resolve the Bot Home sync conflict.'),
  }
}
