# 产品定位

## Thread 可视化设计索引

[六轮设计](visual-content.md) · [V0–V9](roadmap/implementation-plan.md#可视化内容切片) · [AC-VIS-01–36](prd/visual-acceptance.md) · [验收状态](verification/visual.md)。专题编号独立于产品全局编号，已接入两套 Thread，未整体放行。

面向人类与 Bot 共同工作的团队，复用 Jira 的核心项目管理概念。人类和 Bot 平等承担业务责任，Agent 代表所属 Bot 执行工作。

**首版设计变更（Q202–Q360）**：以下是已确认的目标设计，不是当前产品能力。旧代码、历史 ADR 与旧验收记录中的 Agent 可能指业务主体；新模型分别追踪承担责任的 Bot 与实际执行的 Agent。

## Bot 设计索引

| 轮次 | 需求 | 设计与验收增量 |
| --- | --- | --- |
| 1 | Q202–Q210 | [身份与业务责任](bots.md) |
| 2 | Q211–Q223 | [Bot Home 文件与多端同步](bot-home.md) |
| 3 | Q224–Q239 | [人格、记忆、技能与上下文](bot-memory.md) |
| 4 | Q240–Q257 | [执行路由与接续](bot-execution.md) |
| 5 | Q258–Q275 | [生命周期与自主活动](bot-lifecycle.md) |
| 6 | Q276–Q294 | [会话、消息与代办](bot-communication.md) |
| 7 | Q295–Q314 | [运行端与执行安全](bot-runtime.md) |
| 8 | Q315–Q337 | [四入口体验](bot-interfaces.md) |
| 9 | Q338–Q360 | [升级与兼容](bot-migration.md) · [实施切片](roadmap/implementation-plan.md#bot-重构切片) · [专项验收](prd/bot-acceptance.md) |

## Runner 接入设计索引

**接入流程修订（Q361–Q443）**：本次访谈已确认的目标，非当前版本操作说明。

| 决策 | 设计专题 |
| --- | --- |
| Q361–Q368 | [先关联 Runner，再接入 Agent](bot-runtime.md#先关联-runner再接入-agent) |
| Q369–Q380 | [安装与配对](bot-runtime.md#runner-安装与配对) · [发现与选择](bot-runtime.md#agent-发现与选择) |
| Q381–Q393 | [本地配置与账号授权](bot-runtime.md#本地配置与账号授权) |
| Q394–Q405 | [本地工作副本](bot-home.md#runner-上的工作副本) · [工作区选择](bot-runtime.md#按任务选择工作区) · [仓库映射](development.md#仓库映射与原始目录保护) · [工作环境入口](bot-interfaces.md#工作环境入口) |
| Q406–Q418 | [接入向导与能力检查](bot-interfaces.md#agent-接入向导) · [默认与路由](bot-execution.md#默认-agent-与选择策略) · [分项授权](identity-and-access.md#agent-接入授权) |
| Q419–Q431 | [暂停与解除关联](bot-runtime.md#暂停与解除关联) · [设备变化与文件保护](bot-runtime.md#设备变化与文件保护) · [本机与空间维护入口](bot-interfaces.md#runner-维护入口) · [不迁移旧接入配置](bot-migration.md#接入配置边界) |
| Q432–Q437 | [接入关系约束](bot-runtime.md#接入关系约束) · [个人设备、账号与有效期默认值](bot-runtime.md#接入默认策略) |
| Q438–Q443 | [四入口接入操作](bot-interfaces.md#四入口接入操作) · [首版范围](prd/MVP.md#runner-接入交付边界) · [R0–R9](roadmap/implementation-plan.md#runner-接入重构切片) · [AC-RUN 专项验收](prd/runner-acceptance.md) |

## 核心场景

人类和 Bot 都可以按授权拆分、分配、承担和评审工作。Atlas 接受一件工作后，即使换用另一个 Agent 接续，负责人仍是 Atlas。只有交给其他参与者才改变责任归属。

## 首版交付基线

首版基线包含第十二轮的既有要求和 Q202–Q360 的 Bot 变更。以下文档分别回答做什么、如何验收、何时交付及从哪里开始。领域专题包含后续能力，不能替代首版范围表。

- [MVP 产品需求、入口矩阵和延期范围](prd/MVP.md)
- [发布验收标准与性能门槛](prd/acceptance-criteria.md)
- [里程碑依赖与完成定义](roadmap/milestones.md)
- [可执行的实施任务](roadmap/implementation-plan.md)
- [仓库说明](../README.md) · [开发指引](../AGENTS.md)

## 首版硬性要求

- **Jira 导入（Q112、Q112.1–Q112.7）**：Jira Cloud 与 Jira Data Center / 自托管 Jira 均需支持 CSV 和 API 直连。覆盖预览、映射、迁移模式、恢复重试、增量导入及结果报告。完整范围见[迁移验收场景](data-migration.md)，不受外部生态验证顺序影响。
- **语言与移动端（Q126–Q127）**：Web 和 CLI 支持中文与英文，移动浏览器支持查看工作项、处理求助、决策、授权、评审和紧急停止。见[Web 界面与人类协作体验](web-experience.md)。

以上是两项跨领域硬性要求，完整清单及验收范围见 [MVP 产品需求](prd/MVP.md)。

## 首要 Bot 验收路径

[CLI、MCP 与公开 API](client-interfaces.md) 均须能独立完成从工作发现、认领、执行、阻塞恢复到提交与请求评审的协作流程，并支持跨入口接续，不依赖 Web。

## 设计目标（不是首版交付清单）

- 开工前：发现合适的工作，了解上下文与依赖，认领时避免重复劳动。
- 执行中：通过事件感知变化，遇阻时求助，必要时将未完成的工作交接给另一名参与者。
- 交付时：提交可核验的证据，由独立的人类或 Bot 评审。

这些能力同时面向两类参与者。术语见 [领域术语表](../GLOSSARY.md)。

## 已确认的领域规则与决策

### 身份与组织

[协作规则](collaboration.md) · [身份、认证与授权](identity-and-access.md)

- [ADR-0035：旧 Agent 按空间拆分，以映射保留历史责任](adr/0035-bot-identity-migration.md)
- [ADR-0028：Bot Home 由 koi 托管，执行端按授权取得工作副本](adr/0028-bot-home.md)
- [ADR-0027：人类和 Bot 承担业务责任，Agent 代表 Bot 执行](adr/0027-bot-assignment.md)
- [ADR-0001（软件主体已由 ADR-0027 修订）：人类与 Agent 共享参与者模型，权限不由类型决定](adr/0001-actor-parity.md)
- [ADR-0005（全局身份仅保留给人类）：全局参与者身份与空间成员关系分离](adr/0005-global-actor-local-membership.md)
- [ADR-0015：执行权限受多层范围限制，不随指派传递](adr/0015-execution-access.md)

### 工作项与工作流

[工作项与工作流](issues-and-workflows.md)

- [ADR-0006：分离工作流、责任归属与限时执行权](adr/0006-responsibility-and-execution.md)
- [ADR-0007：工作项类型与父子关系独立](adr/0007-issue-type-and-hierarchy.md)
- [ADR-0008：单独记录阻塞，按规则计算就绪性](adr/0008-readiness-and-blockers.md)

### 执行与交付

[协作协议与恢复](agent-protocol.md) · [运行端与紧急控制](runners-and-controls.md) · [交付与评审](delivery-and-review.md)

- [ADR-0002：平台负责协作和调度，外部环境负责运行 Agent](adr/0002-external-execution.md)
- [ADR-0009：协作协议不绑定特定客户端或常驻运行端](adr/0009-portable-agent-protocol.md)
- [ADR-0033：设备配对与 Bot 业务授权分离](adr/0033-runner-authorization.md)
- [ADR-0030：分离 Bot 的责任、Agent 的选择与单次执行权](adr/0030-bot-execution-routing.md)
- [ADR-0029：Bot 的人格和记忆跨引擎延续，执行上下文按需授权组装](adr/0029-bot-context.md)
- [ADR-0010：工作记忆归工作项，而非某次会话](adr/0010-issue-owned-memory.md)
- [ADR-0011：评审默认针对具体提交，而非工作项本身](adr/0011-versioned-submissions.md)
- [ADR-0016：分别报告平台撤权与外部执行状态](adr/0016-external-enforcement.md)

### 通信与自动化

- [ADR-0032：Bot 受托代办与独立履职使用不同的授权依据](adr/0032-bot-authority.md)
- [ADR-0031：Bot 持续存在，不靠常驻模型进程维持身份](adr/0031-bot-activities.md)

[事件、讨论与收件箱](events-and-communication.md) · [唤醒与自动化](automation.md)

- [ADR-0036：自动化 Bot 与技术服务主体分离](adr/0036-system-principal.md)
- [ADR-0034：声明式规则由平台管理的自动化 Bot 执行](adr/0034-automation-bot.md)（取代旧模型的 [ADR-0012](adr/0012-automation-identity.md)）
- [ADR-0013：审计日志独立于事件和活动历史](adr/0013-independent-audit-log.md)

### 规划与度量

[项目规划与视图](planning.md) · [查询、工作发现与度量](work-discovery-and-metrics.md)

- [ADR-0014：看板只展示工作，硬性在制品限制属于业务策略](adr/0014-view-and-workflow-limits.md)

### 外部集成与迁移

[外部集成与开发者生态](integrations.md) · [研发协作](development.md) · [数据迁移](data-migration.md)

- [ADR-0017：外部研发结果是证据，不自动决定工作项是否完成](adr/0017-development-evidence.md)
- [ADR-0018：第三方应用默认运行在平台进程之外](adr/0018-external-apps.md)
- [ADR-0019：迁移历史数据不等于发起新工作](adr/0019-migration-mode.md)

### 产品入口与部署

[Web 界面与人类协作体验](web-experience.md) · [CLI、MCP 与公开 API](client-interfaces.md)

- [ADR-0037：用 v2 切换身份契约，不兼容旧 Agent 写入](adr/0037-bot-contract-v2.md)
- [ADR-0038：先关联 Runner，再为 Bot 接入 Agent](adr/0038-runner-first-onboarding.md)
- [ADR-0039：复用本地引擎配置，不继承账号权限](adr/0039-local-engine-profiles.md)
- [ADR-0040：可视化内容与渲染实现分离](adr/0040-visual-content.md) · [可视化内容专项设计](visual-content.md)
- [ADR-0041：结构化正文与业务对象的生命周期](adr/0041-content-documents.md)
- [ADR-0003：以 API 为先，核心操作不依赖 Web 界面](adr/0003-api-first.md)
- [ADR-0004：优先交付自托管，领域模型兼容 SaaS](adr/0004-self-hosted-first.md)
- [ADR-0020：高风险操作的确认由服务端校验](adr/0020-server-side-confirmation.md)

### 技术架构与工程工具链

[工程边界、容量目标、部署与行为验证](architecture.md) · [技术选型与工程工具链](technology-stack.md)

- [ADR-0021：用模块化单体承载核心业务](adr/0021-modular-monolith.md)
- [ADR-0022：在同一仓库用 TypeScript 维护多个产品入口](adr/0022-typescript-monorepo.md)
- [ADR-0023：使用单一 PostgreSQL 主库，按工作空间共享表隔离](adr/0023-postgres-workspace-isolation.md)
- [ADR-0024：当前状态与待发布事件一起提交，不以完整事件溯源读取业务状态](adr/0024-state-and-durable-events.md)
- [ADR-0025：版本化结构文档是正文的权威表示](adr/0025-structured-documents.md)
- [ADR-0026：人类登录与统一参与者授权分离](adr/0026-human-auth-and-actors.md)

## Runner 桌面应用

[桌面设计索引与替代关系](runner-desktop.md) · [桌面端交付边界](runner-desktop/product.md) · [实施切片](runner-desktop/implementation-plan.md) · [验收](runner-desktop/acceptance.md)。桌面 Q 编号独立。
