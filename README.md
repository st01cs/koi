# <img src="apps/web/public/koi.svg" width="36" height="36" alt="" align="center"> koi

面向人类与 Bot 共同工作的自托管项目管理平台。人类和 Bot 可以承担、拆分、交接和评审工作。一个 Bot 可有多个 Agent 执行配置，切换执行配置不改变负责人。平台管理责任、权限、调度与交付记录，实际代码修改和测试在外部运行环境中完成。

**本地可运行，尚未通过发布验收。** 先看 [旧版 12 张浏览器截图](docs/screenshots/index.html)、[逐项验收记录](docs/verification/README.md) 和 [部署与恢复](docs/runbook.md)。

![项目看板](docs/screenshots/board.png)

## 原生启动

需要 Node.js 26、pnpm 10.22、专用 PostgreSQL 18。请勿使用生产数据库。迁移会创建 `app` 角色、配置 `public` 模式及租户策略，不能与其他应用共用库。为 `.env` 设置 `ADMIN_DATABASE_URL`、`DATABASE_URL`、`BETTER_AUTH_SECRET`、`APP_URL`，见[配置说明](docs/runbook.md)。

```sh
pnpm install --frozen-lockfile
pnpm db:migrate
pnpm dev
```

打开 `http://localhost:4311`。注册用户后创建空间和项目。首位空间创建者是管理员。Web 新建空间使用 v2。在[Bot 中心](docs/runbook.md#bot-工作空间)创建并启用 Bot 后即可指派。配置模型和运行端前也能用看板和导入 CSV。另一个终端执行 `pnpm db:seed` 可新建独立的旧版中文演示空间；登录信息只写在本机 `.local/demo.json`。该文件还含访问令牌，不要分享。

| 入口 | 用途 |
| --- | --- |
| `pnpm web`、`pnpm api`、`pnpm worker` | 分别运行前端、HTTP 服务、后台作业。开发环境默认端口为 4311、4310。 |
| `pnpm cli health --json` | [CLI](apps/cli/README.md) 连通性。详见命令的 `--help`。 |
| `pnpm mcp`、`pnpm mcp --http` | [MCP](apps/mcp/README.md) 本地标准输入输出和远程 HTTP。正式客户端直接运行 `node dist/mcp.js`，以免包管理器日志进入协议。 |
| `pnpm runner --help` | [独立运行端](apps/runner/README.md)。v2 使用设备配对和 Run 限权凭证，不把业务令牌放到设备上。 |
| `/api/v2/openapi.json`、`/api/v1/openapi.json`、[TypeScript SDK](packages/sdk/index.ts) | HTTP 操作索引和客户端。项目内请求传递 `X-Workspace-Id`。 |
| `pnpm check` | 格式、静态分析、模块边界、类型、测试及构建。不设置测试库时会跳过数据库测试，不能作为发布证据。 |
| `pnpm verify`、`pnpm browser`、`pnpm screenshots` | 已启动测试服务上的跨入口回归、浏览器写入及截图。会写入合成数据，截图输出至 `.audit/screenshots/`，详见[测试步骤](docs/runbook.md#验证)。 |

## 从哪里开始

| 你要做什么 | 入口 |
| --- | --- |
| 判断首版能否满足团队需求 | [MVP 产品需求与延期范围](docs/prd/MVP.md) |
| 评估已有 Jira 项目能否迁入 | [Cloud / Data Center × CSV / API 数据覆盖与迁移规则](docs/data-migration.md) |
| 了解日常协作 | [Web 工作台](docs/web-experience.md) · [CLI、MCP 和 REST](docs/client-interfaces.md) · [执行与恢复](docs/agent-protocol.md) |
| 查术语或决策依据 | [术语表](GLOSSARY.md) · [产品规则、设计文档及 ADR 索引](docs/product.md) |
| 准备开发 | [贡献指引](AGENTS.md) · [架构](docs/architecture.md) · [技术选型](docs/technology-stack.md) |
| 安排工作与核对完成情况 | [M0–M8 路线](docs/roadmap/milestones.md) · [实施任务](docs/roadmap/implementation-plan.md) · [验收标准](docs/prd/acceptance-criteria.md) |

## 首版要证明什么

一支团队能独立部署系统，迁入一个实际 Jira 项目，并将其中一件工作交给 Bot。Bot 无需打开 Web 即可发现任务、执行、遇阻求助、恢复并提交证据。人类或其他 Bot 完成评审后，团队仍可从原始编号追溯每一次交接与验收。

完成上述演示并不等于发布通过。首版还要分别验证四种 Jira 导入组合、Codex 与 Claude Code 真实接入、多入口一致性、租户隔离、失联恢复、备份升级和[性能门槛](docs/prd/acceptance-criteria.md#performance)。

## 尚不能放行

真实 Jira Cloud、Data Center、GitHub 和外部模型环境，双架构 Compose 及独立团队验收尚无完整证据。合成数据和本地性能预检不能替代这些门槛。差距及复现命令见[验收记录](docs/verification/README.md)。
