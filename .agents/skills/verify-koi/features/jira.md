# Jira 导入、静默迁移与 Agent 接手

管理员预览并确认合成 Jira CSV，按原编号找回子项，排入迭代后指派给 Atlas。另经 CLI 与 REST 核对不同来源和迁移后的自动化行为。

## Sub-features

- `jira-preview` 预览不产生可见工作项；确认后四项入库并保留父级关联。
- `jira-assign` 原编号搜索、迭代、负责人、状态和 Agent 接受。
- `jira-sources` CLI 处理 Data Center 样本，REST 处理 Cloud 样本。
- `jira-quiet` 编号冲突、身份映射、历史静默及显式启用后的新事件。

## How to get to it (user POV)

- 登录 → 导入 → 输入 CSV → 预览 → 确认；回到看板搜索 `JRA-22`，打开「配置免打扰时段」。
- CLI `import preview` → `import confirm` → `import report`；REST 创建导入、确认、读取报告。Atlas 经 REST 接受指派。

## Driving it with verify-koi

Preconditions:

- `doctor` 成功，ORB 项目仍有 16 项，无 `JRA-22`。需要 Sprint 12、Atlas、ORB-8、可供 Atlas 交付的 ORB-11 以及运行中的 Worker。

- **预览。** 执行 `drive jira`。[Web 流程](../../../../tooling/browser.ts) 从 `nav-import` 将 `JRA-21` 至 `JRA-24` 填入 `import-csv`，点击 `import-preview`。看到 `import-confirm` 后核对项目总数仍为 16，`GET /issues?q=JRA-22` 共 0 项。
- **确认。** 点击 `import-confirm`，60 秒内出现 `import-enable`；数量变为 20。原编号仅命中一条有 `parentId` 的记录。用 `search` → `search-input` 打开该记录。
- **交接。** 在详情选择 `Sprint 12 · 协作体验`、`issue-assignee` → `Atlas · Agent`、`issue-status` → `进行中`。Atlas 读取迭代、负责人和状态，待接受时 `POST /issues/{id}/accept`。刷新后由管理员回读 `assignment=accepted`。
- **其他入口。** [跨入口场景](../../../../tooling/scenarios.ts) 分别运行 CLI 三个 `import` 命令，以及 `POST /imports`、`POST /imports/{id}/confirm`、`GET /imports/{id}`。两条 AC-18 记录均须显示已排期且为 `In Progress`。
- **迁移静默。** [迁移场景](../../../../tooling/migration-behavior.ts) 的冲突编号 `JRA-1` 另分配为 `JRA-2`，不新建主体；历史导入不产生作业、外发、通知或执行，启用后仅新编辑触发一次规则。
- **取证。** 对照 `jira-preview.png`、`jira-completed.png`、`jira-agent.png` 及 `jira-browser.ts.stdout`、`jira-scenarios.ts.stdout`、`jira-migration-behavior.ts.stdout`。三个命令必须分别退出 0。

## Gotchas

- Web 中只等 `import-enable` 出现，不点击。启用后的行为有独立样本。预览可保存导入任务，不能推断数据库零写入。
- 有旧数据、缺迭代、缺可交付项或 Worker 超时均报告失败。用搜索返回的目标编号，不假设每次一定分配 ORB-18。
- 仅验证合成数据与本地导入；不证明真实 Jira 访问、导出兼容性或外部投递。
