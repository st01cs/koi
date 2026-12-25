# koi 验证地图

这是 [verify-koi](../SKILL.md) 的场景索引。改菜单、接口、种子或验收断言时，同时更新地图和驱动。

## 版本选择

[Thread 可视化：AC-VIS-01–36](visual.md)：`drive visual` 在隔离 v2 空间核对两套 Thread 的合成报告，不能证明真实生成。

[Runner 专项：AC-RUN-01–24](runner.md)按 R0–R9 选择场景、设备、账号和证据。`drive runner` 只验证合成设备接入和控制，不启动外部模型。

[Bot 专项：AC-BOT-01–30](bot.md)按 v2 契约检查、独立环境、交叉回读及恢复证据执行，按需使用 `upgrade`、`bot` 和 `recovery`。另有两个独立的[容量命令](bot.md#合成负载预检)。四个旧版驱动只验证 v1，不能证明 Bot 通过。

## Baseline preconditions

从仓库根目录按技能说明运行。只使用新建的临时实例：`READY` 已核实 16 个 ORB 工作项、人类所有者和 Atlas 的身份。`doctor` 必须通过。每个场景只在同一实例运行一次；需要重跑就销毁并重建。

## Driving conventions

单项命令如 `.agents/skills/verify-koi/verify.mjs run board`。下文的 `drive …` 是 `launch` 后在同一 PTY 内发送的等效命令。UI 名称默认指 `getByTestId()`，方括号为 CSS；`runner`、`bot` 和 `recovery` 使用 `/api/v2`，`upgrade` 跨版本，旧版场景使用 `/api/v1`。使用本轮动态 ID，不能硬编码上一次的 UUID。

## Proof and skip reporting

从 `starting.proof` 取证。用 `run.jsonl` 对应场景、操作、状态、退出码和构建版本，配合各文件列出的证据判读。全部列出的入口都要过；一个入口不能替另一个作证。失败时记录命令、缺失前提与观察结果，不标为跳过通过。清理后复查证据。下列编号仅表示相关验收范围，不代表整个 AC 已完成。

## Features

| 驱动 | 用户路径 | 相关验收 |
| --- | --- | --- |
| [runner](runner.md) | 移动和桌面向导、分项授权、能力、[自动领取、开工与送审](runner.md#自动接单与执行)、[Thread 评审与返工](runner.md#thread-评审与返工)、暂停与恢复、变更拒绝、设置、CLI 与 MCP 回读 | AC-07、26、27、AC-BOT-11–13、AC-RUN-01、02、04、06、09、10、14、16、20–23 部分；不代替 AC-RUN-24 |
| [upgrade](upgrade.md) | 七份旧 SQL 预检、追加迁移、冻结拒绝、v2 设置页与 CLI/REST 核验、刷新过期计划 | AC-01、02、05、43、45；AC-BOT-21、24、26 部分 |
| [bot](bot.md) | 七份旧迁移的批准副本演练、Bot 身份与 Home、空间设置 → 自动化的权限和历史、设备、交付、聊天、记忆、调度、Jira 署名、统一待处理与移动审批 | B1–B8 和 B9 部分，不能代替物理设备或外部模型 |
| [recovery](bot.md#恢复演练) | 空闲设备配对、附件备份、旧副本恢复、删除重放、凭证失效、重启回读 | AC-43、AC-BOT-26 部分 |
| [board](board.md) | 人类从看板详情改状态，列表重开，Atlas 经 REST、CLI 回读 | AC-04、07 部分 |
| [jira](jira.md) | Web 导入并分派，CLI、REST 分别验证合成来源和迁移静默 | AC-15、17、18 部分 |
| [delivery](delivery.md) | Agent 经 REST、CLI、MCP 和混合入口分别交付 | AC-28 |
| [mobile](mobile.md) | 窄屏收件箱审批、决策、评审和停止执行 | AC-41 部分 |
| [load](bot.md#合成负载预检)（独立） | v2 合成历史数据、并发读写、搜索、在线消息及事件回读 | AC-46 部分 |
| [import-scale](bot.md#合成负载预检)（独立） | v2 一万行合成 Cloud CSV 首导、重导与父子关系回读 | AC-13、14、46 部分 |
