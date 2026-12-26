# 两版代码返工演练（2026-12-26）

**合成演练通过，真实自举未放行。** 这是[实施计划](../msv-plan.md)的开发记录，不改变 [T02 失败结论](self-development-t02.md)。对照[验收契约](../self-development-runner.md)。未改 Runner 内部实现，平台支持的能力不代表已安装 Desktop 会声明该能力。

## 发生了什么

在隔离工作空间中创建一个合成工作项。V1 新增明细，标题不符合要求；实际检查失败。合成评审要求保留明细、修改标题。删除原工作树并让目标分支新增独立文件。只有意见接续能力的设备无法领单。合成设备声明精确恢复能力后，第二次执行从保护副本恢复，首次修改前核对执行来源、摘要和两份文件。V2 只修正标题。平台回读 V1 失败、V2 执行方自报待核、V2 独立检查通过；浏览器展开第二版记录。收件副本摘要与 V2 一致，新组合检查还要求目标新增文件存在。目标仍是原提交，交付待评审，未合并。

| 切片 | 已复现 | 尚不能证明 |
|---|---|---|
| T01 | 独立构建、临时数据库、API、Worker、浏览器和清理 | 容器多栈隔离、真实设备长期并行 |
| T02 · AC-SD-01、02 | 同名连接隔离、旧租约拒写、专用验证器限制回环访问；撤回共享与急停后合成进程组消失、计数停写、无交付 | 默认 Desktop 的回环探针仍能连接；未证实进程组外写者及全部断网重启路径。平台仍显示设备未确认 |
| T03 · AC-SD-03、04 | 私有索引保存，删除原树后另进程恢复；二进制、删除、路径限制、损坏、空间不足、48,000/48,001 字节、回执重读及清理预览 | 本机仍依赖可信 Git 基线对象。没有异机授权传输、自动删除或 Desktop 大补丁复核联验 |
| T04 · AC-SD-05、06 | 派单与领单均核对前版；错连接、代次变化、撤权和非空树拒绝；回读前后两次授权 | 合成设备与本机工具配合，不代表原生 Desktop 已能恢复；未替真实设备授权 |
| T05 · AC-SD-07 | API 拒绝跨版本复用、手动覆盖与自证通过，Web 分版显示复验过程。检查在还原副本运行，比较前后差异 | 可信复验者负责测量真实性，摘要不是设备签名；未接入真实模型或完整产品测试环境 |
| T06 · AC-SD-08 | 目标前移重算，冲突和失败阻断；临时 Git 仓库用测试审批夹具回读唯一父提交及整树，两次读取回执相同 | 回读函数依赖可信审批提供方，不签发批准、不写分支。未接真实人审与平台集成记录；相同文件的并行变化可能保守拒绝 |
| T07 | 两版使用同一工作项、不同执行，合成脚本走真实 API 与浏览器 | 不是两次真实 Codex；没有人工验收、真实合入或两周持续自举 |

## 如何复跑

按[运行手册](../runbook.md)准备专用 PostgreSQL。执行两次 `pnpm db:migrate`，再运行 `pnpm test tooling/self-dev` 与 `pnpm check`。在 macOS 上运行 `.agents/skills/verify-koi/verify.mjs run runner bot`；其他平台跳过的本机探针不能算通过。默认 Desktop 对照探针为 `pnpm exec tsx tooling/self-development-isolation.ts`，回环可达即失败。

- 专项 4 文件、9 项通过。完整检查 75 文件、494 项通过，无跳过。独立检查使用本机合成 shell 条件，不下载依赖。
- 联验 `run-5HAna4`：两次 doctor，7 条命令退出 0，Runner、Bot 均 PASS，CLEAN 确认删除临时实例。两条预期 DEVICE_STOPPED，其余驱动标准错误为空。检查了 41 张合成截图的缩略图和验证详情。查看本机 `.audit/verify-koi/run-5HAna4/` 下的 `run.jsonl`、`runner-auto-assignment.ts.stdout` 与 `self-development-evidence.png`。其中 synthetic 为真，merged 为假。
- 首两轮 `run-GbuYkG`、`run-7iIJH4` 在 Desktop 撤回共享后的平台执行状态断言失败，均已清理。第二轮已加最多 5 秒回读，仍失败；第三轮加状态诊断通过。没捕获前两次实际状态，原因未定，不能声称稳定复现停止确认。未降低最终断言。

## 可信本机操作

运维人员在受信任的控制目录使用 `pnpm exec tsx tooling/self-dev/local.ts < request.json`。只允许本机私有输入，勿将工作项、模型输出或远端请求直接作为配置。不得指向生产目录。命令不会签发授权、替人评审、更新目标引用或发送平台请求。

- `save`：JSON 提供 action、repo（可信 Git 根）、vault（独立私有目录）、tree（停写后的独立完整副本）、base（完整提交号）、source（执行 UUID）与 paths（已授权相对路径数组）。保存输出中的 artifact.digest 供后续使用。敏感内容检查不能代替人工确定输入范围。
- `verify`：提供 action、repo、vault、digest 与从 0 开始的 index。运行 `pnpm exec tsx tooling/self-dev/local.ts /可信目录/检查脚本 < request.json`，脚本由验证者独立提供，不从待测树加载。命令失败或内容变化不得报通过。
- `propose`：同一命令，输入 action、repo、vault、digest 和 scope；scope 包含 workspace、issue、submissionId、version、revision、runId、ref（完整本地分支引用）。工作空间、工作项、交付及执行均使用平台 UUID。输出 awaiting-review 仅表示可送审，不能充当批准。目标变化后重新生成并重验。

本机命令在临时合成仓库实跑：保存后删除候选副本，首次检查退出 27，第二次通过，组合进入待评审，目标提交未动。联合驱动使用相同库函数而非调用该命令。原始产物仅保存在本机，不随仓库提交。
