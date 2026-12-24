# 核验 B0 升级预览

本场景覆盖 [B0 数据与契约](../../../../docs/roadmap/implementation-plan.md#bot-重构切片)中 [AC-01、02、05、43、45](../../../../docs/prd/acceptance-criteria.md) 和 [AC-BOT-21、24、26](../../../../docs/prd/bot-acceptance.md) 的部分要求。两套合成库都在本轮创建的 PostgreSQL 内，不执行身份切换、备份恢复或外部调用。

## 启动

按 [verify-koi](../SKILL.md) 准备工具，在仓库根目录单独运行：

```sh
.agents/skills/verify-koi/verify.mjs run upgrade
```

交互模式下，等 `launch` 输出 `READY` 后输入 `drive upgrade`。结束时输入 `cleanup`。重试须新建实例。

## 七份 SQL 基线

先检查 `upgrade-legacy.stdout` 两行结果和命令退出码。驱动在单独的临时库执行原七份 SQL，写入同名系统成员、跨空间、暂停、归档、缺资料、失去维护者与孤立引用。两次离线只读检查应一致。追加结构后重跑迁移，[迁移清单](../../../../tooling/migrations.ts)所列脚本应全部不变，旧成员、资料、凭证、作业与事件快照不变，未写入 Bot。在途派发租约、缺失资料、自动化与 Webhook 的孤立创建者必须阻断。冻结 API 应核验同一个计划，拒绝旧写入、Runner 及数量不变的角色变化、租约续期和 Webhook 停用所对应的旧计划。重新预览后核验通过。

## 核对入口

主库的旧空间维持 v1 正常运行。冻结副本才返回 `preflight` 与 `legacyWrites: false`。已启用 v2 的空间拒绝再次预检，返回 `BOT_ALREADY_ENABLED`。实际副本改写由 [bot](bot.md) 单独演练。驱动等 Worker 为七项合成 Agent 指派生成作业，再比较各入口。

1. 查看 `upgrade.contract`。`GET /api/v2/capabilities` 应声明 `v2`、`bot`、`live`、`bots`、`upgrade-preview` 和 `legacyWrites: true`。`/api/v2/openapi.json` 应列出能力、计划、核验三个 GET 操作及 `UpgradePlan`。
2. 用人类管理员读取 `/api/v2/upgrade/plan?target=bot-model` 和 `/api/v2/upgrade/verify?planId=<计划 ID>`。核对 Atlas 保留 ID、系统身份单列。两次响应与下列命令的完整 JSON 应一致。

   ```sh
   node dist/cli.js upgrade plan --target bot-model --json
   node dist/cli.js upgrade check --json
   node dist/cli.js upgrade verify --plan <计划ID> --json
   ```

3. 检查两个计划接口的 `upgrade.denied`。Atlas 应收到 `403 FORBIDDEN`，管理员指定其他空间 ID 应收到 `403 WORKSPACE_DENIED`，向 v2 声明 `x-koi-api-version: v1` 或 `x-koi-identity-model: agent` 应收到 `409 API_VERSION_UNSUPPORTED`。
4. 在 Web 登录后点击 **设置**（`nav-settings`），在 **成员** 中点击 `upgrade-open`。等待 `upgrade-preview`，核对 `upgrade-plan-id`，点击 `upgrade-verify`。等待 `upgrade-verified`。核验通过表示计划未变，不代表可以切换。
5. 驱动经 `POST /api/v1/agents` 新增合成身份 `B0 Preview Probe`。REST 和设置页再次核验旧计划都应收到 `409 UPGRADE_PLAN_STALE`。CLI 的 `upgrade.cli-stale` 同码，退出值为 4。确认 `upgrade-stale` 可见，旧核验标记消失。
6. 点击 `upgrade-refresh` 后重新核验。检查计划 ID 已变、`legacyAgents` 增加一、映射包含新增身份，REST、CLI 和设置页再次一致。

## 证据与排查

在 `starting.proof` 下核对 `run.jsonl` 的 `upgrade.plan`、`upgrade.verified`、`upgrade.change` 和拒绝记录。对照 `upgrade-verified`、`upgrade-stale`、`upgrade-refreshed` 三组 `.png` 和 `.aria.txt`。检查 `upgrade-initial-*`、`upgrade-refreshed-*` 的脱敏命令输出及退出码。不要保存新增身份的凭证或原始响应。

若首次核验前计划 ID 不符，按 `FAIL` 中的阶段和 ID 前缀定位。种子写入后 Worker 仍可能创建作业，改变计划。不要忽略差异或改用页面上的 ID 继续。仅在 `PASS`、`CLEAN.passed` 包含 `upgrade` 且 `scratchRemoved: true` 时记录该场景通过。
