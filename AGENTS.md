# koi 开发指引

先确认本次任务是设计、实现还是验收。仓库已有本地实现和合成验收数据。没有单独授权时不要连接真实 Jira、启动外部模型、写入生产数据或发布软件。项目名为 `koi`（全小写）。运行时产品标识由 `packages/contracts/index.ts` 中的 `product` 统一管理。

## 选择工作范围

Bot 重构以[九轮设计](docs/product.md#bot-设计索引)、[B0–B9 切片](docs/roadmap/implementation-plan.md#bot-重构切片)和[专项验收](docs/prd/bot-acceptance.md)为准。旧代码中的 Agent 可能是业务身份，目标模型只有人类与 Bot 可承担工作，Agent 仅代表所属 Bot 执行。升级前读[身份映射与 v2 边界](docs/bot-migration.md)，不要全局替换名称或把旧版证据当成新模型验证。

Runner 优先接入重构按[设计索引](docs/product.md#runner-接入设计索引)、[R0–R9 切片](docs/roadmap/implementation-plan.md#runner-接入重构切片)和 [AC-RUN 专项](docs/prd/runner-acceptance.md)执行。每个 Agent 只属于一个 Bot 和一个 Runner；旧接入配置不做兼容迁移，不等于允许清库。验证从[Runner 功能地图](.agents/skills/verify-koi/features/runner.md)选择场景，不把旧绑定驱动或模拟引擎当作新版实测。

1. 从[实施计划](docs/roadmap/implementation-plan.md)定位任务，阅读对应的[验收编号](docs/prd/acceptance-criteria.md)。首版取舍看 [MVP](docs/prd/MVP.md)，不要把长期设计全部算作首版。
2. 按改动范围从[领域与 ADR 索引](docs/product.md)选读相关规则。命名遵循[术语表](GLOSSARY.md)。修改关键取舍时同步决策依据、范围及验收，不把实现细节写进术语表。
3. 修改前检查工作树，保留无关改动。按可验收行为交付纵向切片，包含拒绝、重试和恢复路径。新建工程或更改依赖前读[技术选型](docs/technology-stack.md)与[模块边界](docs/architecture.md)。

## 不可破坏的边界

- Web、CLI、MCP、REST 和 Worker 复用应用操作；客户端不直连数据库。跨模块仅使用公开入口。
- 授权按当前参与者和空间判断，租户操作使用事务级上下文与 RLS。指派、维护关系、运行端绑定均不等于授予业务权限。
- 认领、执行租约和工作流状态分开。旧执行不可覆盖新结果。业务变更与待发布事件同事务提交，外部投递须可重试。
- 改动导入、事件、唤醒或外部动作时检查[迁移模式](docs/data-migration.md)。使用合成或脱敏数据，禁止提交明文凭证、原始私有导出或未脱敏执行日志。

## 验证与交接

- 验证 Runner 桌面应用、状态栏、本地服务与包内 CLI 时使用 [$verify-koi-runner](.agents/skills/verify-koi-runner/SKILL.md)。涉及平台接入、租约或业务结果时另跑 `$verify-koi` 的 Runner 专项。
- 验证看板、Jira 导入、Bot 协作、Agent 执行或移动评审时，使用仓库技能 [$verify-koi](.agents/skills/verify-koi/SKILL.md)，按[功能地图](.agents/skills/verify-koi/features/README.md)选择场景，在隔离实例取证。
- 文档变更：检查相对链接、锚点、编号及任务到验收的关联。发现需求冲突时说明冲突与影响，不自行缩减硬性要求。
- 按[运行手册](docs/runbook.md)配置专用库。使用 `pnpm install --frozen-lockfile`、`pnpm db:migrate`。先跑相关模块测试，再执行 `pnpm check`，检查跳过数。`pnpm verify`、`pnpm browser`、`pnpm screenshots` 需要运行中的 API 和 Worker；RLS、锁、事务、租约与迁移使用专用真实 PostgreSQL，不以 SQLite 或生产库替代。
- 报告变更、任务与验收编号、实际执行的检查、结果和未验证事项。外部环境缺失标为受阻，不能用模拟结果宣告真实验收通过。

## 工程布局

- `apps/api` 组合 Fastify、身份与租户上下文；`apps/worker` 调度持久作业。数据库迁移从 `tooling/migrate.ts` 加载。已有 SQL 有校验和，不覆盖历史版本。新增迁移时同步 `Dockerfile`。
- `modules/{execution,migration,automation}` 只经 `index.ts` 对外提供操作。`packages/{contracts,sdk,operations}` 定义可交换类型、客户端和 CLI/MCP 操作目录。`apps/web`、`apps/runner` 不直连数据库。
- 变更功能时同步 [AC 记录](docs/verification/README.md)，不把设计文档当作已通过的验证。仅将人工检查过的合成截图放入 `docs/screenshots/`。运行截图、日志和构建清单写入 `.audit/`，不要提交或整目录上传。证据中禁止包含 session、令牌、密钥和真实私人数据。详见[归档规则](docs/runbook.md#验证产物)。
