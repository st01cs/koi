import type { useText } from '../ui.tsx'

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
    BACKGROUND_DENIED: t(
      '未获后台授权，请核对 Agent 的项目权限和 Runner 本机批准。',
      'Background access denied. Check the Agent’s project permissions and local Runner approval.',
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
