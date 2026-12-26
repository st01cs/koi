# 审计与离线诊断

## Sub-features

审计筛选、日期拒绝、预览与导出一致、停服后只读诊断。

## How to get to it (user POV)

主窗口进入 `Logs and diagnostics`；服务不可用时进入 `Inspect offline`。终端使用 `koi-runner doctor --offline --json`。

## Driving it with Playwright and verify.py

- [UI 驱动](../SKILL.md#drive)先完成向导产生 `configure` 审计，再打开 `Last 100 audit events`。搜索 `configure`，`Module=workspace` 隐藏事件，`service` 恢复。UTC 结束日期早于开始日期时拒绝预览。改回事件当日，展开 `Preview local diagnostics`，点 `Confirm export`，实际下载文本应与预览逐字一致、事件非空且不含临时根目录。
- 服务退出后点 `Inspect offline`、`Export offline report`，下载的 JSON 与本机只读报告一致。检查 `ui.log` 的 `Offline report export after service shutdown passed`。
- `"$v" offline "$app"`：先暂停并回读，再停止自建服务。CLI 离线报告必须 `live=unknown`、运行数为零、审计数大于零，前后均无控制 socket。检查 `offline` 和 `clean` 事件。

## Gotchas

未产生配置事件必须失败，不能改断言允许空导出。离线报告不证明服务在线或已修复；当前用例没有远程维护请求、真实凭据或历史业务数据。
