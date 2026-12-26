# T02 授权、安全与停止复验

**未放行。** 本次复验覆盖 [AC-SD-01、02](../self-development-runner.md#联合验收场景) 的部分路径。平台收到撤回报告后能拒绝旧执行。macOS 上的 Runner 外层沙箱仍能访问同机测试服务。完成下列隔离与停写复验前，不向自举任务开放稳定实例，不进入 T03 联合验收。

## 仓库授权与执行租约

1. 在隔离 PostgreSQL 上按[运行手册](../runbook.md)配置普通应用账号和迁移账号。把 `MIGRATION_TEST_DATABASE_URL` 指向同一专用库的普通账号。运行 `pnpm test apps/api/bots/routing/repository.test.ts`，不得跳过。
2. 按 [verify-koi](../../.agents/skills/verify-koi/SKILL.md) 执行 `.agents/skills/verify-koi/verify.mjs run runner bot`。查看本轮的 `runner-runner-flow.ts.stdout`、`bot-bot-flow.ts.stdout`、`run.jsonl` 和错误输出。

| 路径 | 实际观察 | 证据范围 |
|---|---|---|
| AC-SD-01 仓库撤回 | 修复前，只上报其他仓库时，自动路由仍选中了目标绑定。修复后，保留绑定批准也无法派发。撤掉无关别名时，目标任务仍能续租。 | [PostgreSQL 场景](../../apps/api/bots/routing/repository.test.ts)直接驱动设备报告和执行操作。使用合成设备，不启动模型。 |
| AC-SD-01 Desktop 联调 | 在一次性 Git 仓库授权并完成一次交付，原索引和工作区内容不变。通过 Desktop 取消共享再刷新，手动派单返回 `DISPATCH_UNAVAILABLE`，工作项仍待接单，执行历史未增加。 | [平台驱动](../../tooling/runner-flow.ts)调用 Desktop 运行时及隔离 API。使用合成工具、内存凭据和临时仓库，不代表原生窗口执行了任务。 |
| AC-SD-02 同名共享重建 | 手动派单后，Desktop 在两次报告之间撤回共享并用同一别名重新共享。首次复现时，工作项保持待接单的断言失败。修复后，另行审批不会使旧派单重新生效。平台回读零次执行，工作项仍待接单。管理员能重新派单并撤回新单。 | [Desktop 驱动](../../tooling/runner-flow.ts)使用本机共享功能和合成命令。平台检测绑定的批准是否从非暂停报告中消失，只暂停接单不增加授权代次。 |
| AC-SD-02 旧执行 | 设备报告移除目标别名后，心跳返回 `REPOSITORY_DENIED`。恢复同名别名后，原执行续租和提交均返回 `ROUTE_REVOKED`。 | 覆盖别名消失和本机批准撤回。平台只能处理已收到的变化，不能识别从未上报的撤回。 |
| AC-SD-02 停止与恢复 | [交付控制驱动](../../tooling/bot-delivery.ts)逐个回读被撤销的执行，含主执行和另一台设备上的辅助执行。停止及恢复后均为 `canceled`、`deviceStop=unconfirmed`，旧心跳被拒绝。 | 平台停止接收旧结果。恢复调度不会恢复旧租约，也不证明本机进程已停。 |

## 运行中撤权与急停

在 macOS 上按上面的步骤运行 Runner 驱动。在 `runner-runner-flow.ts.stdout` 中查找 `AC-SD-02 Desktop unshare` 和 `AC-SD-02 Desktop emergency`。这两项各用一个新工作项。合成命令在独立工作树中每隔 0.1 秒写入一个字节，最多写 150 次。驱动等到 Desktop 报告进程启动后，才按执行编号定位工作树，避免与准备工作树的操作争用锁。

| 设备操作 | 本机观察 | 平台回读 |
|---|---|---|
| 写入中撤回仓库共享 | 撤回前文件持续增长，撤回后本机历史为 `cancelled`。 | 同一工作项仅有这次执行，状态为 `canceled`，交付记录为零。 |
| 暂停接单，再本机急停 | 暂停后文件继续增长。急停后本机历史为 `cancelled`，本机策略保持 `stopped`。 | 同一工作项仅有这次执行，状态为 `canceled`，交付记录为零。 |

两次停止前，驱动都用信号 0 确认写入进程组存在。停止后相同探测返回 `ESRCH`，文件长度在随后 500 毫秒内不变。原仓库的 Git 状态、暂存内容和工作区文件均未改变。两次中断各产生一条预期的 `DEVICE_STOPPED` 诊断。

平台两次都保留 `deviceStop=unconfirmed`。上述进程检查由验收驱动完成，平台没有收到停写回执。不能据此自动接管旧工作树。该场景使用 Desktop 运行时和合成命令，未覆盖原生应用重启、脱离进程组的写入者或失联设备。

本次隔离联调编号为 `run-ciAH3M`。Runner 和 Bot 均通过，临时实例已清理。复跑网络探针仍退出 1。两次迁移后执行 `pnpm check`，471 项测试通过，无跳过。本轮日志为 `stop-final.log`、`stop-final-check.log` 和 `stop-network.log`。

## macOS 本机证据

按 [verify-koi-runner](../../.agents/skills/verify-koi-runner/SKILL.md) 构建当前源码的开发预览包。默认链接器构建的 Rust 宏库报告 LINKEDIT 对齐错误。复验仅为本次构建选择已安装的 Command Line Tools，未切换系统默认工具链。

```sh
DEVELOPER_DIR=/Library/Developer/CommandLineTools RUSTUP_TOOLCHAIN=1.96.0 CARGO_NET_OFFLINE=true RUSTFLAGS=-Cdebuginfo=0 pnpm runner:preview
```

开发包 ZIP 的 SHA-256 前缀为 `49e28e1c93d4`。同一开发包的就绪、暂停与急停、离线诊断均通过并清理。暂停在重启后保持，常规恢复成功；急停后重启仍拒绝常规恢复。空实例不能证明在途命令已终止。另跑 [Desktop 核心测试](../../apps/runner/desktop-core.test.ts)，合成任务覆盖撤权中断、重复执行拒绝和重启后未知状态。

## 网络隔离未通过

在 macOS 候选执行环境中运行 `pnpm exec tsx tooling/self-development-isolation.ts`。该[探针](../../tooling/self-development-isolation.ts)只创建临时目录和一个随机端口的回环服务。它调用 Desktop 使用的[外层沙箱](../../apps/runner/engine-sandbox.ts)，不读取实际服务地址，不启动模型。前后两次对照请求都须成功。

本轮命令退出 1。工作树内能写，不能读写相邻的合成文件，但沙箱内的请求取得了测试服务返回的标记。该结果证明**仅靠当前外层沙箱无法隔离同机服务**。没有访问日常稳定实例，也没有验证模型内部沙箱或其他网络拓扑。未收到标记但原因不明时，探针也会失败。

在本机用 `sandbox-exec` 套用第二层策略时，内层策略在启动命令之前返回 `sandbox_apply: Operation not permitted`。命令没有执行，这次尝试不算隔离通过。

下一轮用独立网络环境隔离稳定实例与候选实例，再核对合成稳定服务和获准服务的访问结果。平台与 Runner 还需联合验证同名空间跨连接拒绝、重叠写入、断网撤权、租约到期、急停后脱离进程组的写入者和工作树接管。记录本机实际停写与平台撤销的时间线，不能用平台状态代替进程证据。

## 首轮记录

在隔离 PostgreSQL 上连续执行两次迁移。仓库别名和本机批准的撤回测试均通过。`pnpm check` 的测试阶段 471 项通过，无跳过，包含专项用例。Runner 和 Bot 隔离流程均通过。联合驱动使用同一构建，检查结束后已清理。未连接真实外部服务。构建的大分块提示不影响本次测试结论。

本地证据编号如下。

- 平台 `run-fLMBC6`。
- Desktop `intake run-ong1jcqg`、`offline run-qb3_lqjh`、`doctor run-skfo5zcq`。

本地保留 `.audit/self-dev/` 下的 `verified.log`、`t02.log`、`desktop4.log`、`native-proofs.log` 与 `isolation.log`。复验时以新产生的证据为准，不提交原始日志和开发包。
