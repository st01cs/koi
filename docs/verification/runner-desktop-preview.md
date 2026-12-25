# Runner 桌面开发预览验证记录

2026-12-25，Apple Silicon，macOS 27.2.1，Node 26.15.1，Rust 1.96.0。基线 `643580c`，开发分支 `st01cs/runner-desktop-d0`。本轮只验证开发预览。[D0](runner-d0.md) 的待补项仍有效，未锁定正式框架。没有使用真实 Jira、模型账号、生产数据或发行凭据。

## 切片与缺口

编号指 [AC-DESK](../runner-desktop/acceptance.md)。以下均未整项签收。详细范围见[实施计划](../runner-desktop/implementation-plan.md)。

| 切片 | 已验证的部分 | 尚缺的主要证据或功能 |
|---|---|---|
| D1 · 05、41、44 | 版本化本机套接字、并发服务拒绝、错误版本不能暂停、旧 Runner 回归 | 旧执行循环尚未迁入桌面服务，缺客户端来源核验和事件续传 |
| D2 · 15、42 | SQLite 迁移中途杀进程后恢复，备份、拒绝降级、秘密引用轮换与失效 | 未接系统凭证库，未覆盖全部业务数据和回滚防复活 |
| D3 · 01–03、45 | 菜单栏、主窗、面板，合成 Chromium 检查双语 13 入口、主题、键盘与错误恢复 | 入口不等于页面完成，工作环境、存储、Agents 未接入，缺任务卡、风险角标及辅助技术实测 |
| D4 · 04–08、43 | 临时 launchd 服务与 GUI 各自退出，重启保留暂停 | 首次引导、登录启动、睡眠唤醒、活跃任务退出和崩溃保护未完成 |
| D5 · 09–12 | 同名空间按服务地址隔离，旧引用无法复活连接 | 本轮只测本机元数据，未接浏览器、配对、换机或平台撤权 |
| D6 · 13–16 | 合成可执行文件发现、替换检测、私有配置目录 | 缺真实账号、模型策略及服务端授权闭环 |
| D7 · 17–20、33 | 授权子集、过期、撤权、急停、拒绝普通恢复及跨重启状态 | 系统身份核验程序已编译，未代用户操作弹窗；审批未接 GUI 和实际任务 |
| D8 · 21–24、47 | 合成回调验证无授权拒绝、撤权中止、重复拒绝、未知状态保留槽位 | 未接真实聊天、输出流、人工介入、平台回传和进程树终止 |
| D9 · 25–30 | 临时 Git 仓库验证文件版本、删除、二进制、确认摘要和隔离树 | 缺桌面仓库操作、私有凭证、完整文件及 Home 流程 |
| D10 · 13–16、21–24 | 四种工具的合成文件发现与配置隔离 | 未使用四个真实引擎，未验证登录、推理与取消 |
| D11 · 31–32 | 本机 Run 索引、Diff、回执校验及清理资格拒绝 | 没有实际交接、持久回执或删除；未完成管理界面 |
| D12 · 33–40、43 | 单槽、未知占槽、账号后台额度跨配置累计、当前服务日志和诊断 | 缺公平队列、资源压力、电源时段、通知、诊断包和多级恢复 |
| D13 · 44、I01–I28 | 包内 CLI、开发 ZIP 和 DMG，验证部分命令 | `connect`、`disconnect` 拒绝并返回 9；参数、旧版接管、更新、回滚、卸载及发行签名未完成 |
| D14 · 01–48、I01–I28 | 发行证据清单校验器和反例测试 | 缺同一候选包两条真实业务闭环、两台物理设备、最低系统、72 小时稳定性、签名公证和人工审查，禁止放行 |

## 复核

- [开发预览操作](../../apps/runner-desktop/README.md#运行桌面开发预览)。`.audit/desktop/final-preview.log` 记录 GUI 暂停，CLI 读回服务 PID 79300，关闭 GUI 后仍为 79300。重启后 PID 79374 且仍暂停，CLI 恢复成功。急停后再次重启，普通恢复失败，状态仍为 `stopped`。未运行模型任务。
- `.audit/desktop/ui.log`、`panel-en.png`、`overview-zh.png` 来自合成 Chromium。检查了两张截图，PID 42 和 Example 均为测试数据。不能用于证明原生系统行为。
- `.audit/desktop/runner.log` 与 `.audit/verify-koi/run-Ge44BK/` 记录 `verify-koi run runner` 合成平台回归。`runner-flow`、`auto-assignment` 返回 0，最终 PASS 和 CLEAN。不是桌面端配对或真实调用证明。
- `.audit/desktop/preview-gn185uzu/Runner-Development.dmg` 为 55,245,716 字节，SHA-256 `a357f786603f110f2abb785ff284c2ecc73db2748776d9575255b3ccaf26ba40`。`hdiutil verify` 通过，只读挂载后 `codesign --verify --deep --strict` 和包内 `version`、`help` 成功，映像已弹出。开发签名不等于发行者验证。
- `node tooling/runner-release.ts candidate.dmg review.json <独立复核后的清单摘要>` 检查附件和构建一致性，不能判断声明是否属实。本轮没有正式审查清单，校验退出 1，记录见 `.audit/desktop/release.log`。
- `.audit/desktop/final-check.log` 记录隔离 PostgreSQL 全新迁移后的 `pnpm check`。lint、类型检查、构建通过，56 个测试文件、405 项通过，0 跳过。Web 构建仍有 Chart 分块体积提示。早期并发检查中快照测试超时，调整了新增 Git 集成测试的超时，未修改既有测试门槛。
