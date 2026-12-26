# 暂停、恢复与急停

## Sub-features

暂停新接单、普通恢复、紧急停止、重启持久化和拒绝绕过。

## How to get to it (user POV)

从菜单栏面板或主窗口概览使用暂停、恢复和急停按钮；终端使用开发包内 `koi-runner`。仅操作脚本创建的空白实例。

## Driving it with verify.py and Playwright

- 运行 [Launch](../SKILL.md#launch)，在原生日志核对 GUI 暂停、退出界面后服务仍在、重启保持暂停、CLI 恢复、急停后重启拒绝恢复。
- `"$v" intake "$app"`：逐次核对 `pause → paused`、`resume → ready`、`emergency-stop → stopped`。同一临时库重启后再次为 `stopped`，`resume` 退出 1，下一次 `status` 仍为 `stopped` 且 `paused=true`。核对进程更替及最后的清理行。
- [UI 驱动](../SKILL.md#drive)在面板按角色点击 `Pause intake`、`Resume intake`；模拟错误后有 alert，`Retry connection` 可恢复。`Emergency stop` 后取消 `Authenticate to recover`，不能出现 `Resume intake`。

## Gotchas

空实例 `ready` 不意味着已被授权接单。无活跃任务，不能证明取消实际工作或租约安全；模拟拒绝不代表系统认证。CLI 当前把 STOPPED 映射为通用失败 1，须结合前后状态和成功的 IPC 读取判定。
