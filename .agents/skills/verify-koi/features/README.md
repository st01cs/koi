# koi 验证地图

这是 [verify-koi](../SKILL.md) 的场景索引。改菜单、接口、种子或验收断言时，同时更新地图和驱动。

## Baseline preconditions

从仓库根目录按技能说明运行。只使用新建的临时实例：`READY` 已核实 16 个 ORB 工作项、人类所有者和 Atlas 的身份。`doctor` 必须通过。每个场景只在同一实例运行一次；需要重跑就销毁并重建。

## Driving conventions

单项命令如 `.agents/skills/verify-koi/verify.mjs run board`。下文的 `drive …` 是 `launch` 后在同一 PTY 内发送的等效命令。UI 名称默认指 `getByTestId()`，方括号为 CSS；接口以 `/api/v1` 为前缀。使用本轮动态 ID，不能硬编码上一次的 UUID。

## Proof and skip reporting

从 `starting.proof` 取证。用 `run.jsonl` 对应场景、操作、状态、退出码和构建版本，配合各文件列出的证据判读。全部列出的入口都要过；一个入口不能替另一个作证。失败时记录命令、缺失前提与观察结果，不标为跳过通过。清理后复查证据。下列编号仅表示相关验收范围，不代表整个 AC 已完成。

## Features

| 驱动 | 用户路径 | 相关验收 |
| --- | --- | --- |
| [board](board.md) | 人类从看板详情改状态，列表重开，Atlas 经 REST、CLI 回读 | AC-04、07 部分 |
| [jira](jira.md) | Web 导入并分派，CLI、REST 分别验证合成来源和迁移静默 | AC-15、17、18 部分 |
| [delivery](delivery.md) | Agent 经 REST、CLI、MCP 和混合入口分别交付 | AC-28 |
| [mobile](mobile.md) | 窄屏收件箱审批、决策、评审和停止执行 | AC-41 部分 |
