# 人类和 Bot 承担业务责任，Agent 代表 Bot 执行

直接将工作指派给 Agent 会让切换执行配置与转移责任混在一起。首版将软件侧参与者改为仅属于一个工作空间的 Bot，每个 Agent 只代表一个 Bot 行动；同一 Bot 可有零到多个 Agent，拥有跨执行保留的工作目录。这样做保留了人机平等和交接连续性，但必须分别追踪业务主体与执行来源，并迁移旧身份及历史关联。

## 影响

[Q202–Q210](../bots.md) 已确认，新建 v2 空间已采用此模型。修订 [ADR-0001](0001-actor-parity.md) 的软件参与者类型和 [ADR-0005](0005-global-actor-local-membership.md) 的全局身份范围；人类仍可跨空间。保留[责任与执行分离](0006-responsibility-and-execution.md)和[工作项共享记忆](0010-issue-owned-memory.md)，不长期并行支持两套指派模型。
