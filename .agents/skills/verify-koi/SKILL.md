---
name: verify-koi
description: "验证 koi 的 Web、CLI、MCP 和 REST 用户流程。需要复现改动、回归看板、Jira 导入、旧 Agent 交付、Bot 身份与执行、Runner 配对和 Agent 接入、Thread 可视化、评审与返工、Bot Home、会话、迁移或移动评审、提供截图与状态回读证据时使用。"
---

# verify-koi

先读 [功能地图](features/README.md)，按改动选场景并读对应文件。先区分版本：涉及 Bot 或 v2 时读 [Bot 专项](features/bot.md)，执行契约检查并按编号取证，不用下列旧驱动代替。只改 v1 时跑四项。涉及 Bot 主链跑 `bot`，升级与恢复分别跑 `upgrade`、`recovery`，B9 基线同版跑七项。用当前工作树构建隔离实例，不接管用户的开发服务，不连接生产数据库。真实 Jira、模型等外部验证必须另行明确授权，旧驱动只用合成数据。

验证项目自动接单或执行时运行 `runner`，核对[三种策略与重试](features/runner.md#自动接单与执行)。验证 [Thread 评审与返工](features/runner.md#thread-评审与返工)时同轮跑 `runner bot`，核对 v1 修改、返工、v2 送审、批准完成和仅批准对照。单跑 `bot` 不覆盖设备领取。涉及 R0–R9 时先读 [Runner 专项](features/runner.md)，执行 `runner`，按 AC-RUN 逐项取证。R9 同轮复验时在七项基线后追加 `runner`。验证独立安装产物时另跑[独立 Runner 探针](features/runner.md#独立-runner-探针)。合成上报不证明引擎发现、设备接续或真实调用。未执行的流程记为未运行，缺少外部授权记为受阻。

B0 升级预检选 [upgrade](features/upgrade.md)。下列启动和清理流程通用。`upgrade` 先验证七份旧 SQL 的隔离副本，再用带 v1 种子的实例核验 v2 预览；不运行正式迁移或切换。

## Launch

在仓库根目录以普通用户执行。需要 Node 26、pnpm 10.22、PostgreSQL 18 的 `initdb` 和 `postgres`、`lsof`。若本机已有 [local.sh](../../../tooling/local.sh) 使用的 Apple Silicon 工具，先执行：

```sh
export PATH="$PWD/.local/tools/node_modules/.bin:$PWD/.local/tools/node_modules/@embedded-postgres/darwin-arm64/native/bin:$PATH"
```

`recovery` 还需要兼容 PostgreSQL 18 的 `pg_dump` 和 `pg_restore`。若不在 PATH，指定可信的绝对目录 `PGTOOLS`；macOS 非标准工具链可另设 `KOI_PG_LIB` 指向所需动态库目录。只传给隔离恢复进程，不导入用户环境文件。

首次安装运行 `pnpm install --frozen-lockfile`。浏览器按 `CHROMIUM` 绝对路径、macOS 的 `/Applications/Chromium.app/Contents/MacOS/Chromium`、Playwright Chromium 顺序选择；缺失时执行 `pnpm exec playwright install chromium`。无需 `.env`、Docker 或预置数据库。

```sh
# 双 Thread 合成图表、链接、筛选、响应式截图和无障碍快照，不启动模型
.agents/skills/verify-koi/verify.mjs run visual
# 一次性执行；也可只保留需要的场景名
.agents/skills/verify-koi/verify.mjs run board jira delivery mobile
# Runner 接入、授权、自动接单与执行、生命周期。使用合成设备上报，不调用模型
.agents/skills/verify-koi/verify.mjs run runner
# 新模型与恢复
.agents/skills/verify-koi/verify.mjs run bot recovery
# B9 本地复验，必须是同一轮
.agents/skills/verify-koi/verify.mjs run upgrade bot recovery board jira delivery mobile
# R9 本地复验，包含 B9 基线
.agents/skills/verify-koi/verify.mjs run upgrade bot recovery board jira delivery mobile runner
# 用七项或八项同轮的 starting.proof 目录名替换 run-XXXXXX
.agents/skills/verify-koi/verify.mjs audit run-XXXXXX
```

B9 的[合成负载预检](features/bot.md#合成负载预检)在七项之外。先确认临时卷空闲超过 8 GiB，依次执行，不与其他压测共用主机。每条命令自建并销毁一个独立实例。不要把它们传给 `run` 或 `drive`。

```sh
.agents/skills/verify-koi/verify.mjs load
.agents/skills/verify-koi/verify.mjs import-scale
```

若需逐步观察，在独立 PTY 中改用下列命令，保持标准输入打开：

```sh
.agents/skills/verify-koi/verify.mjs launch
```

记录 `starting` 的 `proof`、`cwd`。脚本复制当前源码、复用已安装依赖，构建 Web 和服务端，初始化临时 PostgreSQL，迁移并启动 API、Worker，生成合成数据。只等 `READY`：已完成 Doctor 并确认项目含 16 项工作。监听地址为本轮分配的 `127.0.0.1` 动态端口，Web 与 API 同源。不要改用默认演示端口。修改源码后先 `cleanup`，再重新启动以包含改动。

## Doctor

在上述 PTY 的 `Commands:` 后输入 `doctor`，异常时先重做此只读检查。自动模式每次 `drive` 前也会执行。比较 `doctor` 与 `READY` 的 URL、端口、PID、含 SQL 的构建摘要和空间 ID。只有 `recovery` 内的 `restarted` 会替换 API 和 Worker 的 PID，之后按新 PID 比对。检查包括 `lsof` 端口归属、Worker 存活及就绪日志、构建摘要和首页匹配、`/api/v1/health`、OpenAPI 标题 `koi`、人类与 Agent 的 `/api/v1/me` 以及 Agent 对 ORB-8 的项目访问。任何一项失败都停止，不切换到其他实例。

## Drive

在同一 PTY 内逐行发送，等上一步返回再继续。例如：

```text
doctor
drive board
cleanup
```

[`drive visual`](features/visual.md)、`drive runner`、`drive bot`、`drive recovery`、`drive jira`、`drive delivery`、`drive mobile`、`drive upgrade` 可在清理前各执行一次。它们是会话命令，不能直接在 shell 里运行。看板操作通过 Playwright 登录，点击 `lane-In Progress` 下的 `issue-ORB-8`，将 `issue-status` 切到 `In Review`，刷新并从 `nav-list` 重开；再让 Atlas 用 REST 和 CLI 回读。其他入口和断言以地图为准。需要重试时从新实例开始，不能改库或删除断言来满足前提。

## Evidence

- 只认本轮 `proof`（`.audit/verify-koi/run-…/`）。读 `run.jsonl`，逐项核对 `doctor`、`drive`、操作和回读记录或脚本 `command` 退出码、`PASS`。再检查地图列出的 PNG、ARIA 快照或 `.stdout`，查看 `.stderr` 中的异常。不要只看最终截图或退出码。
- 走真实 UI、公开 API、CLI、MCP；不调用内部 setter 或测试专用接口。用第二个视图、事件或读取接口证明写入。预览不能靠名称判断无副作用：核对确认前项目数量和搜索结果，确认后核对新增数量；迁移静默另查作业、通知和投递。只在产品已有的外部边界允许替身，明确区分合成输入与真实外部验收。
- 汇报场景、实际入口、关键前后状态、构建摘要、证据路径及缺口。缺前提或缺入口算未通过，附失败命令与原因，更新对应 `Gotchas`。不要发布凭证、请求头、私有导出或原始服务日志。此地图不替代[全量验收](../../../docs/prd/acceptance-criteria.md)。

`audit` 只读检查七项基线同轮通过、Doctor、恢复重启、跨入口摘要、基线截图和 `CLEAN`。同轮含 `runner` 时还检查接入和自动接单两份摘要、12 张接入、5 张自动接单与送审、7 张评审与返工截图。单独运行 `runner` 按[专项地图](features/runner.md)核对证据，不满足基线审计条件。缺项或混用不同构建时报错。退出码 0 仅代表本地证据齐备，输出 `release: false`。仍须人工看图、检查失败和跳过项，并按 [AC-47](../../../docs/prd/acceptance-criteria.md) 汇总；此命令没有发布权限。

## Cleanup

交互模式结束时输入 `cleanup`；EOF、批处理结束和执行报错也走清理。只关闭本轮 Chromium、Worker、API 和 PostgreSQL，删除临时源码、数据库、附件和凭证。不得按进程名全局停止。若强制中断导致没有 `CLEAN`，先核实 `starting.cwd`、进程工作目录和端口归属，只清理能确认属于本轮的资源并报告异常。

要求退出码 0、每个目标都有 `PASS`、`CLEAN.passed` 与目标一致、`scratchRemoved: true`。清理后用 `ls -l` 检查 `proof`，打开对应证据确认仍可读；空的 `.stderr` 正常。失败也保留 `run.jsonl`，不能用上一次成功的产物替代。

## Helpers

[visual.mjs](visual.mjs) 由隔离实例复制到临时目录运行，不单独启动。唯一随技能分发的可执行文件是 [verify.mjs](verify.mjs)：`./.agents/skills/verify-koi/verify.mjs run board` 或 `./.agents/skills/verify-koi/verify.mjs launch`。它在临时目录内复用[Runner 接入](../../../tooling/runner-flow.ts)、[自动接单、送审与返工](../../../tooling/auto-assignment.ts)、[托管自动化](../../../tooling/bot-automation.ts)、[Bot 主链](../../../tooling/bot-flow.ts)、[浏览器审批](../../../tooling/bot-browser.ts)、[恢复](../../../tooling/bot-recovery.ts)、[旧库预检](../../../tooling/upgrade-behavior.ts)、[seed](../../../tooling/seed.ts)、[浏览器](../../../tooling/browser.ts)、[跨入口场景](../../../tooling/scenarios.ts)、[迁移](../../../tooling/migration-behavior.ts)、[交付](../../../tooling/entries.ts) 和 [移动操作](../../../tooling/ops-browser.mjs) 脚本。不要在共享演示环境直接运行这些写入脚本来代替隔离验证。
