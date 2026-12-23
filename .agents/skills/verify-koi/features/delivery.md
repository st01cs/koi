# Agent 从发现工作到请求评审

Agent 在不打开 Web 的情况下发现、认领、执行和交付工作，遇到阻塞后恢复原执行，并向另一位成员请求评审。

## Sub-features

- `delivery-claim` 发现推荐工作并按相同幂等键重试认领。
- `delivery-resume` 执行实际本地测试、上传文件、保存检查点、阻塞和恢复。
- `delivery-review` 提交产物与证据，核对评审人和事件。

## How to get to it (user POV)

- 单入口：公开 REST、CLI（如 `work next --json --input -`）或 MCP stdio 工具 `work_next`。
- 混合入口：CLI 开工，MCP 获取上下文和上传，REST 处理阻塞，沿用同一执行交付。

## Driving it with verify-koi

Preconditions:

- `doctor` 成功。[入口脚本](../../../../tooling/entries.ts) 另建可推荐工作的 AC-28 项目、Delivery Agent 和与其不同的授权评审人。

- **启动。** 执行 `drive delivery`。四条[交付路径](../../../../apps/cli/workflow.ts) 各自 `whoami`、`issue_create`、`brief`、`work_next`，推荐结果包含本次新建项。
- **认领。** 同键两次 `issue_claim` 版本相同，负责人是当前 Agent。`work_start` 产生 `running` 执行，`work_context` 中能找到同一 ID。
- **外部工作。** `node --test total.test.mjs` 先失败，修正 `total.mjs` 后通过。`file_upload` 和 `work_checkpoint` 留下附件与检查点。缺少配置时 `work_block`、`run_suspend`，读取工作项应为 `ready=false`。
- **恢复与交付。** 补配置，`work_resolve`、`run_resume` 回到原执行，`run_heartbeat` 显示有效租约；`node integration.mjs` 通过。`work_submit` 引用附件和测试证据，评审为 `open`，再 `run_finish`。读取事件和工作项，关键事件各一次，工作项未自动完成。
- **取证。** 检查 `delivery-entries.ts.stdout` 恰有 `rest`、`cli`、`mcp`、`mixed` 四条 JSON。逐条对应 `issueId`、`runId`、`submissionId`、`reviewerId`、`steps` 与 `history`；混合路径必须跨入口。

## Gotchas

- 工作未被推荐、缺独立评审人或某一入口缺失都算失败，不得用 Web 代办或用 REST 代替 MCP。
- 首次单测失败与缺配置为预期的可恢复错误。最终驱动需退出 0。这里只测本地程序和 stdio，不证明远程 MCP 或真实模型可用。
