---
name: verify-koi
description: "验证 koi 的 Web、CLI、MCP 和 REST 用户流程。需要复现改动、回归看板、Jira 导入、Agent 交付或移动评审、提供截图与状态回读证据时使用。"
---

# verify-koi

先读 [功能地图](features/README.md)，按改动选场景并读对应文件。不指定范围时跑四项。用当前工作树构建本地实例，不接管用户的开发服务，不连接真实 Jira、模型或生产数据库。

## Launch

在仓库根目录以普通用户执行。需要 Node 26、pnpm 10.22、PostgreSQL 18 的 `initdb` 和 `postgres`、`lsof`。若本机已有 [local.sh](../../../tooling/local.sh) 使用的 Apple Silicon 工具，先执行：

```sh
export PATH="$PWD/.local/tools/node_modules/.bin:$PWD/.local/tools/node_modules/@embedded-postgres/darwin-arm64/native/bin:$PATH"
```

首次安装运行 `pnpm install --frozen-lockfile`。浏览器按 `CHROMIUM` 绝对路径、macOS 的 `/Applications/Chromium.app/Contents/MacOS/Chromium`、Playwright Chromium 顺序选择；缺失时执行 `pnpm exec playwright install chromium`。无需 `.env`、Docker 或预置数据库。

```sh
# 一次性执行；也可只保留需要的场景名
.agents/skills/verify-koi/verify.mjs run board jira delivery mobile
```

若需逐步观察，在独立 PTY 中改用下列命令，保持标准输入打开：

```sh
.agents/skills/verify-koi/verify.mjs launch
```

记录 `starting` 的 `proof`、`cwd`。脚本复制当前源码、复用已安装依赖，构建 Web 和服务端，初始化临时 PostgreSQL，迁移并启动 API、Worker，生成合成数据。只等 `READY`：已完成 Doctor 并确认项目含 16 项工作。监听地址为本轮分配的 `127.0.0.1` 动态端口，Web 与 API 同源。不要改用默认演示端口。修改源码后先 `cleanup`，再重新启动以包含改动。

## Doctor

在上述 PTY 的 `Commands:` 后输入 `doctor`，异常时先重做此只读检查。自动模式每次 `drive` 前也会执行。比较 `doctor` 与 `READY` 的 URL、端口、PID、构建摘要和空间 ID。检查包括 `lsof` 端口归属、Worker 存活及就绪日志、构建摘要和首页匹配、`/api/v1/health`、OpenAPI 标题 `koi`、人类与 Agent 的 `/api/v1/me` 以及 Agent 对 ORB-8 的项目访问。任何一项失败都停止，不切换到其他实例。

## Drive

在同一 PTY 内逐行发送，等上一步返回再继续。例如：

```text
doctor
drive board
cleanup
```

`drive jira`、`drive delivery`、`drive mobile` 可在清理前各执行一次。它们是会话命令，不能直接在 shell 里运行。看板操作通过 Playwright 登录，点击 `lane-In Progress` 下的 `issue-ORB-8`，将 `issue-status` 切到 `In Review`，刷新并从 `nav-list` 重开；再让 Atlas 用 REST 和 CLI 回读。其他入口和断言以地图为准。需要重试时从新实例开始，不能改库或删除断言来满足前提。

## Evidence

- 只认本轮 `proof`（`.audit/verify-koi/run-…/`）。读 `run.jsonl`，逐项核对 `doctor`、`drive`、操作和回读记录或脚本 `command` 退出码、`PASS`。再检查地图列出的 PNG、ARIA 快照或 `.stdout`，查看 `.stderr` 中的异常。不要只看最终截图或退出码。
- 走真实 UI、公开 API、CLI、MCP；不调用内部 setter 或测试专用接口。用第二个视图、事件或读取接口证明写入。预览不能靠名称判断无副作用：核对确认前项目数量和搜索结果，确认后核对新增数量；迁移静默另查作业、通知和投递。只在产品已有的外部边界允许替身，明确区分合成输入与真实外部验收。
- 汇报场景、实际入口、关键前后状态、构建摘要、证据路径及缺口。缺前提或缺入口算未通过，附失败命令与原因，更新对应 `Gotchas`。不要发布凭证、请求头、私有导出或原始服务日志。此地图不替代[全量验收](../../../docs/prd/acceptance-criteria.md)。

## Cleanup

交互模式结束时输入 `cleanup`；EOF、批处理结束和执行报错也走清理。只关闭本轮 Chromium、Worker、API 和 PostgreSQL，删除临时源码、数据库、附件和凭证。不得按进程名全局停止。若强制中断导致没有 `CLEAN`，先核实 `starting.cwd`、进程工作目录和端口归属，只清理能确认属于本轮的资源并报告异常。

要求退出码 0、每个目标都有 `PASS`、`CLEAN.passed` 与目标一致、`scratchRemoved: true`。清理后用 `ls -l` 检查 `proof`，打开对应证据确认仍可读；空的 `.stderr` 正常。失败也保留 `run.jsonl`，不能用上一次成功的产物替代。

## Helpers

唯一随技能分发的可执行文件是 [verify.mjs](verify.mjs)：`./.agents/skills/verify-koi/verify.mjs run board` 或 `./.agents/skills/verify-koi/verify.mjs launch`。它在临时目录内复用 [seed](../../../tooling/seed.ts)、[浏览器](../../../tooling/browser.ts)、[跨入口场景](../../../tooling/scenarios.ts)、[迁移](../../../tooling/migration-behavior.ts)、[交付](../../../tooling/entries.ts) 和 [移动操作](../../../tooling/ops-browser.mjs) 脚本。不要在共享演示环境直接运行这些写入脚本来代替隔离验证。
