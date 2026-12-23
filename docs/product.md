# 产品定位

面向人类与 Agent 共同工作的软件研发团队，复用 Jira 的核心项目管理概念，不追求逐项复制功能或界面。协作模型也应适用于独立开发者带多个 Agent、以 Agent 为主的团队，以及非研发工作。

## 核心场景

人类提出一个需求后，Agent 可以拆分工作、分配给人类或其他 Agent、提交成果并接受评审。人类和 Agent 可以互相安排和评审工作；当权限与工作流允许时，项目可以在没有额外人工干预的情况下推进。

## 首版交付基线

第十二轮已确认首版范围与交付顺序。以下文档分别回答做什么、如何验收、何时交付及从哪里开始。领域专题包含后续能力，不能替代首版范围表。

- [MVP 产品需求、入口矩阵和延期范围](prd/MVP.md)
- [发布验收标准与性能门槛](prd/acceptance-criteria.md)
- [里程碑依赖与完成定义](roadmap/milestones.md)
- [可执行的实施任务](roadmap/implementation-plan.md)
- [仓库说明](../README.md) · [开发指引](../AGENTS.md)

## 首版硬性要求

- **Jira 导入（Q112、Q112.1–Q112.7）**：Jira Cloud 与 Jira Data Center / 自托管 Jira 均需支持 CSV 和 API 直连。覆盖预览、映射、迁移模式、恢复重试、增量导入及结果报告。完整范围见[迁移验收场景](data-migration.md)，不受外部生态验证顺序影响。
- **语言与移动端（Q126–Q127）**：Web 和 CLI 支持中文与英文，移动浏览器支持查看工作项、处理求助、决策、授权、评审和紧急停止。见[Web 界面与人类协作体验](web-experience.md)。

以上是两项跨领域硬性要求，完整清单及验收范围见 [MVP 产品需求](prd/MVP.md)。

## 首要 Agent 验收路径

[CLI、MCP 与公开 API](client-interfaces.md) 均须能独立完成从工作发现、认领、执行、阻塞恢复到提交与请求评审的协作流程，并支持跨入口接续，不依赖 Web。

## 设计目标（不是首版交付清单）

- 开工前：发现合适的工作，了解上下文与依赖，认领时避免重复劳动。
- 执行中：通过事件感知变化，遇阻时求助，必要时将未完成的工作交接给另一名参与者。
- 交付时：提交可核验的证据，由人类或 Agent 评审。

这些能力同时面向两类参与者。术语见 [领域术语表](../GLOSSARY.md)。

## 已确认的领域规则与决策

### 身份与组织

[协作规则](collaboration.md) · [身份、认证与授权](identity-and-access.md)

- [ADR-0001：人类与 Agent 共享参与者模型，权限不由类型决定](adr/0001-actor-parity.md)
- [ADR-0005：全局参与者身份与空间成员关系分离](adr/0005-global-actor-local-membership.md)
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
- [ADR-0010：工作记忆归工作项，而非某次会话](adr/0010-issue-owned-memory.md)
- [ADR-0011：评审默认针对具体提交，而非工作项本身](adr/0011-versioned-submissions.md)
- [ADR-0016：分别报告平台撤权与外部执行状态](adr/0016-external-enforcement.md)

### 通信与自动化

[事件、讨论与收件箱](events-and-communication.md) · [唤醒与自动化](automation.md)

- [ADR-0012：自动化规则以独立受限的 Agent 身份执行](adr/0012-automation-identity.md)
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
