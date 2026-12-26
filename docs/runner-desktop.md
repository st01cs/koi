# koi Runner 桌面端设计

2026-12-25 · 设计已确认，D0 已初测，待补验。面向 Mac 的菜单栏应用，配有独立管理窗口、用户级后台服务和基础 CLI。首版目标是个人电脑和基础共享设备。Tauri 是待验证方案，不是已通过验收的框架。

先读 [1.0 范围](runner-desktop/product.md)，再按[实施计划](runner-desktop/implementation-plan.md)定位交付切片和[验收条件](runner-desktop/acceptance.md)。[项目术语](../GLOSSARY.md)与[桌面术语补充](runner-desktop/glossary.md)配套使用。

## 决策索引

Q 编号仅指本次桌面访谈，不等同于主仓库同号问题。前十二轮保留完整产品方向，第十三轮 Q288–Q308 确定交付边界；发生范围差异以 Q294 为准，不降低安全要求。D 是实施切片，验收列数字是 AC-DESK 后缀，P 和 I 分别为原型及发行专项。

| 决策 | 专题 | 关联切片 | 主要验收 |
|---|---|---|---|
| Q1–10 | [产品边界](runner-desktop/product.md) | D0–D14 | 01–48 |
| Q11–25 | [菜单栏、窗口与生命周期](runner-desktop/experience.md) | D3–D4 | 01–08、45 |
| Q26–44 | [设备身份与连接](runner-desktop/connections.md) | D5 | 09–12 |
| Q45–66 | [工具、账号与模型](runner-desktop/engines.md) | D6、D10 | 13–16 |
| Q67–89 | [本机授权与安全](runner-desktop/authorization.md) | D7 | 17–20 |
| Q90–115 | [执行、介入与成果](runner-desktop/execution.md) | D8、D11 | 21–24、31、37 |
| Q116–136 | [工作环境与文件保护](runner-desktop/workspaces.md) | D9 | 25–30 |
| Q137–147 | [存储与工作区生命周期](runner-desktop/storage.md) | D11 | 31–32、35 |
| Q148–176 | [资源、并发与本机准入](runner-desktop/resources.md) | D12 | 33–36 |
| Q177–206 | [通知、日志与诊断](runner-desktop/diagnostics.md) | D12 | 37–40、43 |
| Q207–232 | [桌面 CLI 与兼容策略](runner-desktop/cli.md) | D13 | 44 |
| Q233–258 | [架构与技术选型](runner-desktop/architecture.md) | D0–D3 | P01–P16、41–43、46 |
| Q259–287 | [安装、更新与发行](runner-desktop/distribution.md) | D13–D14 | I01–I28、47–48 |
| Q288–295 | [首版范围及延期](runner-desktop/product.md) | D0–D14 | 01–48 |
| Q296–298 | [实施顺序与业务闭环](runner-desktop/implementation-plan.md) | D0–D14 | P01–P16、47 |
| Q299–305 | [放行与证据标准](runner-desktop/acceptance.md) | D14 | 01–48、I01–I28 |
| Q306–308 | 本索引、替代关系与交接 | 设计阶段 | 文档检查 |

## 架构决策

[0048 界面与服务分离](adr/0048-runner-desktop.md) · [0049 空间身份](adr/0049-runner-connection-identity.md) · [0050 桌面技术路线](adr/0050-desktop-stack.md) · [0051 本机 IPC](adr/0051-runner-ipc.md) · [0052 本机状态](adr/0052-runner-local-state.md)

## 主仓库整合清单

**Q306–Q307** 原始资料保留在设计提交 `491f3c6`。此处已整合到独立开发分支。基准为本地 master `643580c`，以下路径相对该版本，只描述与原基线的差异。合并前复核最新术语、索引、ADR 编号及验收引用，按条款合并，不能用本工作区文件覆盖原术语表。

| 原依据 | 桌面版调整 | 仍须保留 |
|---|---|---|
| `docs/prd/MVP.md` 排除菜单栏 | Q1–Q10、Q289 改为首版核心入口 | Linux 无桌面要求，Intel 单列 |
| `docs/bot-runtime.md` Q370–371 | Q30–Q35、Q261 以 App/浏览器、Web 唤起及手动码配对 | 临时码、设备信任、后台执行另批 |
| `docs/bot-interfaces.md` Q405、Q430、Q438 | Q3、Q37、Q71 本机确认与 Web 业务管理分工 | 平台多入口一致性，不远程解除本机限制 |
| `apps/runner/README.md`、`docs/runbook.md` | Q207–232 复杂授权、账号、仓库、清理转 GUI，旧脚本先迁移 | 平台 `koi`、无桌面操作与受控恢复 |
| `apps/runner` 既有连接与服务管理 | Q26–44 每空间独立连接，Q264–266 兼容项核验后接管 | 原有身份约束，旧式绑定不自动转换 |
| `docs/technology-stack.md`、`docs/architecture.md` | Q233–258 增加桌面外壳、IPC、本机 SQLite | 平台 PostgreSQL 与执行边界不变 |
| `packaging/runner`、`docs/runbook.md` | Q259–287 桌面整包更新和回滚 | 独立非桌面交付要求 |
| `docs/prd/runner-acceptance.md`、`docs/verification/README.md` | Q301–305 追加桌面专项；AC-RUN-22/23 分清平台入口和本机批准 | AC-RUN、相关 AC-BOT、AC-47，旧证据不自动沿用 |

**Q308** 原访谈阶段仅交付设计、计划与验收定义。不合并分支，不改其他工作区，不新建应用或安装依赖。D0 须另行授权；正式版本还需真实设备、账号调用许可与发行凭证。

后续已单独授权 D0，仅开展隔离原型。见[验证记录](verification/runner-d0.md)。
