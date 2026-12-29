# 本地交付与验收记录

## 自举开发

[T02 授权、安全与停止](self-development-t02.md)记录 AC-SD-01、02 的平台回归、Desktop 联调与未通过的网络隔离探针。

[两版代码返工演练](self-development-loop.md)补充 T02–T06 的平台与本机证据。T07 仅跑合成案例，不替代真实自举。

## Runner 桌面集成

2026-12-29 · R0/R7、AC-RUN-02、AC-DESK-17：隔离 PostgreSQL 核对个人连接首版作者证明，桌面合成心跳核对首次设置未接单时预授权、后续项目与后台资格、撤销；策略测试覆盖拒绝、旧申请、不同连接与工具、原目录写入及急停恢复。Chromium 合成桥验证个人入口、范围选择与撤销。未使用真实系统身份验证或外部模型。

2026-12-29，R3、R7 / AC-RUN-09、14、21 平台后台授权修复。`run-X5AY1x` 的 PostgreSQL 路由与授权测试 15 项通过，覆盖空间范围、过期版本、非管理员、旧心跳及撤销。`run-xl0oSe` 单独运行 `auto-assignment.ts`，Chromium 验证平台关闭提示、取消与显式补授权，等待本机批准期间不执行，恢复后自动领取一次。使用合成设备，未更改用户授权或调用外部模型。`run-OaYKVT` 隔离 `pnpm check` 531 通过、1 跳过。完整 runner 两次在 `runner-flow.ts:426` 撤销共享后等待服务端取消超时，未通过全项。

2026-12-29，R7 / AC-RUN-21、AC-BOT-19 草稿 Bot 真实测试入口。旧界面 `run-sl0Bab` 复现 Agent 已接入但未下发、测试禁用且测试旁缺少启用入口。修复后 `run-EfbN1U` 的完整 Runner 专项 PASS CLEAN。移动 Chromium 验证管理员明确启用后等待本机批准，取消确认不入队，确认后指定 Agent 收到测试，合成 OK 回执在页面显示通过。未调用外部模型。隔离副本 `run-dDmPgh` 的 `pnpm check` 返回 0（529 通过、1 跳过），外围脚本在重建后检查旧构建指纹失败，不计作该脚本通过。

2026-12-28，接入简化第一阶段，R7 / AC-RUN-09、10、14、20、21 和 D7 / AC-DESK-17、19、33 相关回归。隔离 PostgreSQL 与浏览器 `run-qqH4UJ` 的接入、自动指派通过：直接选择设备与工具、切换范围清空确认、单项目自动执行写入 L2 后仍待本机批准。之前两次撤销共享后服务端取消超时，完整复跑通过，未定位偶发原因。`.audit/phase1-finalcheck.log` 记录使用系统临时目录的 `pnpm check`，529 通过、1 跳过。`preview-dcujvnu4` 的 592335.468749 通过 ZIP 内嵌合成审批、原生暂停重启和 CLI 恢复，doctor、intake、offline 均 PASS CLEAN。未用真实账号验证系统审批或调用外部模型。

2026-12-28，D3、D12 / AC-DESK-02、33 打包回归。`.audit/pkgcheck/old.log` 记录从 b3247a.448179 原包内嵌页面复现仅工作项获批时有补充按钮、两项均获批时没有。`wrong-version.log`、`stale.log` 分别记录错误版本和旧服务被拒绝。`build.log` 对应 `preview-7o7c5qad` 的 b3247a.449530：候选 ZIP 解压后校验签名、前端及服务、版本和六种合成状态，原生暂停、重启及 CLI 恢复通过；doctor、intake、offline 均 PASS CLEAN。按钮点击仅验证合成 IPC，不证明真实设备授权或工作项执行。

2026-12-28，D12 / AC-DESK-33、R3 / AC-RUN-09、14、21 后台资格专项。`.audit/bg2/` 的 `red.log`、`active-red.log` 记录缺失诊断和最后一次额度在运行中消失的复现；`focus.log` 记录 44 项通过，`check.log` 记录 517/517。桌面合成 IPC 验证单独补充后台批准，`gui-approved.png` 为构建前端合成场景。`build.log` 对应 `preview-qsggsc_h`，原生预览、doctor、intake、offline 通过。首次 `run-TqBgOJ` 撤销共享时服务端取消超时，独立复跑 `run-AohI4U` 接入与自动指派通过，含旧心跳、额度为零、恢复自动领取。未向真实设备授权或调用外部模型，不代表实际工作项已执行。

2026-12-28，AC-DESK-33、AC-RUN-09、14、21 相关回归。`.audit/koi2/probe.mjs` 对两版前端构建产物注入合成 IPC，`before.log`、`after.log` 记录待批准、已过期、已批准时的额度入口数从 0/0/1 变为 1/1/1。`client/verify.mjs` 验证额度保存不代替批准；`desktop-runtime.test.ts` 验证额度为正但未批准时无后台资格、无租约。`build.log` 对应 `preview-rf8jppw0`，原生预览及 doctor、intake、offline 通过。隔离实例 `run-XqGwQg` 的 Runner 接入和自动接单专项通过，`check.log` 记录 510/510 通过。未验证真实设备授权或调用外部模型。

2026-12-28，D3 / AC-DESK-02 相关显示专项。`client/verify.mjs` 检查版本号前导零和底部位置。Chromium 载入构建产物并使用合成 IPC，确认导航栏与预览面板左下角均为 `b3247a.445907`，与 `preview-eadrmpf8` 的 ZIP 文件名一致。`.audit/version/` 下 `main.png`、`panel.png` 为合成截图；`build.log` 记录原生预览通过，doctor、intake、offline 均 PASS CLEAN。非 AC-DESK-02 全项验收。

2026-12-28，AC-DESK-33、AC-RUN-09、14、21 后台准入专项。`desktop-runtime.test.ts` 用合成账号验证项目获批时本机额度为零、资源受限和用尽均不报告后台资格，条件满足后请求租约。Chromium 合成界面验证按账号调整额度，不改变平台上限，未实际通过系统授权。`.audit/atlas-bg/` 的 `final.log` 记录 510/510 通过，`package.log` 记录 preview-u89p93vx 开发包检查。并行专项在撤销共享后等待服务端取消超时，独立复跑 `run-7ufN9H` 的 runner 和自动指派通过。不代表任何真实账号已获后台授权。

2026-12-28，R0、R5 / AC-RUN-02、14 局部回归。桌面端错误丢弃全空间 scratch 绑定。`desktop-runtime.test.ts` 修复前同空间项目列表为空，修复后允许显式批准工作项及后台执行，验证领取请求、撤权和跨空间拒绝。`.audit/atlas/` 记录 `before`、`after`、`check.log`（509/509）、`build.log`（preview-pduup_s_）。隔离平台首次专项在撤销共享后等待服务端取消超时，复跑 `run-OrOfBl` 的 runner 和自动指派通过。未登录真实空间，无法确定特定任务的阻塞原因。

2026-12-28，D5 / AC-DESK-10 界面回归。`client/verify.mjs` 在 Chromium 连接临时本地服务，确认浏览器配对入口可见，配对码默认折叠，点击展开、收起后按 Enter 重开仍保留合成输入。未提交配对码。

2026-12-28，工具安装 T01–T14（D6、D10 / AC-DESK-13–16 相关子项，R3 / AC-RUN-08 失败诊断）。`desktop-catalog.test.ts`、`tool-catalog.test.ts`、`desktop-launch.test.ts` 验证自定义目录、安装实例持久化、账号选择、运行时固定、禁网版本检查、变更阻断与修复。Chromium 经临时服务 IPC 添加合成工具并确认版本 9.8.7。`preview-bbv40oil` 通过原生包预览、doctor、intake、offline 和 ZIP 校验。包内 Node 配合源码探针禁网检查本机 Codex 0.179.0。隔离 PostgreSQL 迁移与 `pnpm check` 重跑 508/508 通过（并行构建时曾有一项合成 Claude 超时）。见 `.audit/tools/` 内 `ui`、`regression.log`、`build.log`、`verify.log`。`manager.png` 是合成组件图。未手动验证原生选择面板，未接真实平台、密钥或模型，不代表四工具真实调用、并发隔离或模型策略全项通过。

2026-12-28，R3 / AC-RUN-08 诊断启动专项。macOS 上 npm 安装的 Codex 通过 `/usr/bin/env node` 启动，原桌面端子进程找不到 Homebrew Node。`apps/runner/desktop-launch.test.ts` 在真实系统沙箱中运行合成 Node 入口，拒绝继承用户 PATH。旧实现返回 `ADAPTER_FAILED`，修复后收到 `OK`。开发包 `preview-t3oimprf` 的 Node 和 guard 配合源码启动器通过本机 Codex `--version` 探针。见 `.audit/live-test/` 中 `before.log`、`after.log`、`version.log`、`build.log`。未发起计费模型调用，不能反推历史失败实例或宣告真实模型测试通过。

2026-12-28，D5 / AC-DESK-10 私有 CA 配对专项（非整项验收）。开发包 `preview-pjhkna12` 使用本地库版本 10。`desktop-tls.test.ts` 使用合成 HTTPS 服务验证错误根不覆盖、指纹确认、端口隔离、核对/确认、重启后 SDK 提交、拒绝重定向及移除后拒绝访问。`.audit/private-ca/` 下 `final-focused.log` 记录 38 项通过；`ui-YJmgf7Xn/ui.log` 记录 Chromium 通过临时服务 IPC 验证导入前拒绝、导入后可生成验证值、取消与移除；`final-build.log`、`doctor.log` 记录原生包和隔离服务验证。`handshake.log` 仅验证目标服务默认证书链不受信、指定根后 TLS 握手成功；未使用真实身份配对，未向该服务领取或回传任务。

2026-12-28，D3 / AC-DESK-01 显示复查。`preview-wf9giu5_` 固定 28 点状态栏宽度，显式使用纯图像按钮。AppKit 项、窗口可见性和图像布局检查通过，人工查看 `tray-button.png` 按钮缓存确认锦鲤轮廓。`.audit/tray/build.log` 记录原生暂停摆尾、重启保护和离线检查。按钮缓存不是整屏截图，不证明系统菜单栏未被隐藏或挤占。

2026-12-28，D3 / AC-DESK-01 图标微调。`preview-2jb1yrsi` 加宽锦鲤前身，保留原眼睛、尾鳍路径和摆尾时序。原生 8 帧首尾一致，每帧轮廓连通，仅右上尾鳍区域变化。`verify-koi-runner` 就绪、急停重启和离线检查通过，见 `.audit/round/` 的 `measure.log`、`final.log`、`verify.log`。

2026-12-28，D3 / Q13 / AC-DESK-01 图标调整。开发包 `preview-k_jothy_` 改用 20 × 18 点俯视回游锦鲤。原生暂停探针捕获的 8 帧首尾一致，160 × 144 模板中变化仅在右上尾鳍区域（x 91–153、y 3–64），每帧轮廓连通且上下未裁切。见 `.audit/curve/final.log` 和 `measure.log`。

2026-12-28，D3 / Q13 / AC-DESK-01 图标调整。开发包 `preview-hpl34tws` 取消鱼鳞，鱼身纵向缩放 1.30 倍，保持 29 × 18 点画布，不缩放眼睛和尾鳍。与前版的 8 倍模板比较，中央鳞片区域透明像素从 588 降至 0；8 帧首尾一致，仅第 0–57 列变化。原生暂停探针和 `verify-koi-runner` 的 doctor、intake、offline 通过，见 `.audit/plump/` 下 `final.log`、`measure.log`、`verify.log`。

2026-12-28，D3 / Q13 / AC-DESK-01 更新。按用户要求，菜单栏仅保留 29 × 18 点的鲤鱼，不再附加状态字符；风险提示保留在悬停文案、面板和通知。开发包 `preview-ero7fzzy` 的原生暂停探针逐帧检查按钮标题为空。8 帧首尾一致，232 × 144 模板仅第 0–56 列有变化，四片镂空鳞纹静止。证据 `.audit/scales/final.log`、`.audit/scales/koi.gif`。`verify-koi-runner` 的 `run-bj02tjy2`、`run-5lq0oxy2`、`run-nkkhvnuh` 均 PASS CLEAN。未逐一人工检查所有状态的悬停文案。

2026-12-28，D3、D12（AC-DESK-01、02、37、45 子项）。[复验步骤](../../.agents/skills/verify-koi-runner/features/navigation.md)。Apple Silicon 开发包 `preview-qrmqbhgo`，`.audit/fish/final.log` 记录 GUI 暂停触发一次摆尾。原生状态栏模板 8 帧首尾一致，放大至 176 × 144 后仅第 0–56 列透明度变化。静音、同状态去重和短任务由 Rust 测试覆盖；未改系统减少动态效果设置。`verify-koi-runner` 的 `run-lyr6qh4w`、`run-qwqniemo`、`run-pp1bm4ig` 分别通过就绪、急停重启和离线诊断。`ui-Hluc2cvm` 为 Chromium 中英文 13 入口和临时服务检查；`.audit/fish/compare.log` 对照 Web 和桌面 CSS，在相同布局下明暗主题主按钮、普通按钮截图分别相同，不代表整窗像素相同或 VoiceOver 通过。

[verify-koi-runner](../../.agents/skills/verify-koi-runner/SKILL.md) · [桌面功能地图](../../.agents/skills/verify-koi-runner/features/README.md)。2026-12-26 技能自验：`.audit/verify-koi-runner/` 下 `build-HfPtV6ZB` 原生开发预览，`run-my06ze0t` 就绪检查、`run-oxq0kgpx` 急停重启拒绝恢复、`run-4mg7vir1` 停服后离线读数均 PASS CLEAN；`ui-daXgAZWM` Chromium 交互和下载核对通过。覆盖 AC-DESK-05、20、38、43–45 子项；浏览器桥接不证明原生认证或正式发行。

[恢复、更新及最新回归证据](runner-desktop-recovery.md)（开发包，未放行）。

[D1–D14 实现、隔离证据和剩余验收](runner-desktop-integration.md)：开发包，未放行。

## Thread 可视化

[AC-VIS-01–36 跟踪表](visual.md)：双 Thread 已通过合成浏览器测试，真实 Agent 未授权，未整体放行。

## Thread 评审与返工

2026 年 12 月 25 日，M5.2、B4、B7（Q47–48、Q263，AC-07、AC-26、AC-27、AC-BOT-11–12 子项）。[复验步骤](../../.agents/skills/verify-koi/features/runner.md#thread-评审与返工)及[使用和升级说明](../runbook.md#评审与返工)。

- `verify-koi` 隔离实例 `run-y14hKw`，构建摘要前缀 `2decf5620881`。八条路径同轮通过并清理，`audit` 核对 51 张 PNG。人工核对 `.audit/verify-koi/run-y14hKw/` 的七张 `review-` 截图和 `runner-auto-assignment.ts.stdout`。WEB-1 从评审中退回进行中，旧 Runner 等待升级，恢复后并发领取只有一个成功。v2 再次进入评审中；未核实就完成返回 409，未写入批准。移动端核实后批准完成，刷新仍有两版记录，REST 读回两次后台执行、两次交付、两次评审，全程未手动接单或派发。
- 同一构建的独立实例 `run-WJ4mY4` 使用校验并解包的 macOS ARM64 Runner 1.3.0。合成子进程从实际输入核对原任务、评审意见、前版摘要和成果引用，返回新版，批准后读回 `Done`。见 `.audit/rework/final-package.log`。未连接真实模型、真实 Jira 或局域网服务，不作为发布认证。
- 从 `c21b965` 的迁移清单升级临时 PostgreSQL，再次迁移显示 `unchanged`。相关测试 38 项通过。首次全量检查与打包、浏览器验证并发时，Runner 家目录隔离用例超过 5 秒；保留原超时重跑 `pnpm check`，43 个文件、292 项通过、0 跳过，构建成功。见 `.audit/rework/upgrade.log`、`related2.log`、`check.log`、`final-audit.log`。

## Bot 自动开工与交付送审

2026 年 12 月 25 日，M2.1、M5.2、B4、B7（Q28–29、Q47、Q263，AC-07、AC-26、AC-BOT-11–12 子项）。[复验步骤](../../.agents/skills/verify-koi/features/runner.md#自动接单与执行)及[既有交付处理](../runbook.md#bot-自动接单与执行)。

- 修复前，隔离实例 `run-JMlTD6` 中 WEB-1 已成功执行并有一份待评审提交，领取、交付、结束后均读到 `To Do`。见 `.audit/review/red.log` 和 `before.png`。
- 修复后，`verify-koi` 同轮 `run-adMiMH`（构建摘要前缀 `f428a359d145`）八条路径通过、清理完成。`audit` 检查 44 张 PNG，人工核对 `.audit/verify-koi/run-adMiMH/` 中五张 `auto-` 截图和 `runner-auto-assignment.ts.stdout`。WEB-1 在领取时进入进行中，提交时已进入评审中，执行结束和刷新后仍在评审中。仅接单的 WEB-2 仍在待处理。运行与交付各一次，未手动接单或派发。首次 Bot 回归发现旧探针复用送审前的版本编辑工作项；改为验证旧版本冲突，回读版本后再编辑、重提。
- 独立实例 `run-V1MoDj` 使用本机构建、校验并解出的 macOS ARM64 Runner 1.2.0，验证自动领取后交付送审。见 `.audit/review/packaged.log`。仅使用合成引擎，未连接真实模型或变更局域网数据。
- 专用 PostgreSQL 相关测试 24 项通过，覆盖仅结束不送审、重复交付、后续阶段保护、自定义状态、路径和权限限制。隔离 `pnpm check` 通过，42 个文件、264 项、0 跳过。见 `.audit/review/targeted-final.log`、`.audit/review/check.log`、`.audit/review/audit.log`。

## 项目自动接单与执行

2026 年 12 月 25 日，B4、B7、R3、R5（Q263、Q270–271、Q326，AC-BOT-11–13、AC-RUN-09、14、21 子项）。[复验步骤](../../.agents/skills/verify-koi/features/runner.md#自动接单与执行)及[启用说明](../runbook.md#bot-自动接单与执行)。

- `verify-koi` 在 `run-NxIbfw` 同一构建（摘要前缀 `e7f3633f7905`）完成八条路径、清理和 `audit`。42 张 PNG 通过文件检查，人工核对 `.audit/verify-koi/run-NxIbfw/` 的 `auto-policy.png`、`auto-waiting.png`、`auto-result.png` 三张。浏览器中默认仅通知和 L1 自动接单均为零执行，另一个项目仍仅通知。L2 明确纳入已有待接受项后，缺后台许可时 Thread 显示 `BACKGROUND_DENIED`。恢复后两个并发领取请求仅一个成功。`runner-auto-assignment.ts.stdout` 回读 `pending` → `accepted`，后台运行和交付各一次，未手动接单或派发。
- 另在隔离实例 `run-b1bkK3` 校验本机构建的 macOS ARM64 Runner 1.2.0 安装包并解出运行。配置新项目自动执行，只创建指派，独立进程通过心跳发现工作并成功完成后台执行。见 `.audit/auto/packaged.log`。两轮均只用合成输入，未调用真实模型，不代签 AC-RUN-24。
- PostgreSQL 回归先复现暂停期间丢失唤醒、撤回单次授权后重复派发、失效指派阻塞后续任务。修复后复测通过，并验证改派、项目撤权后重授、显式仅分配、定时和停用策略。`5f186cf` 合成库升级及二次迁移通过。隔离 `pnpm check` 通过，41 个文件、257 项、0 跳过。见 `.audit/auto/pg-final.log` 和 `.audit/auto/check.log`。

## Runner 一次确认与项目范围

2026 年 12 月 24 日，R0、R3–R5、R7–R8（Q408、Q414，AC-RUN-02、09、10、14、15、20–23 子项）。[复验步骤](../../.agents/skills/verify-koi/features/runner.md)及[升级步骤](../runbook.md#runner-范围授权升级)。

- `verify-koi` 的 `run-JUfp3k` 完成 `doctor`、`drive runner`、`drive bot` 和清理。Chromium 桌面及 390 × 844、REST、CLI、MCP stdio 交叉回读。一项 Agent 对应两个指定项目；改为全空间后新增项目得到第三条绑定；撤销后为零，账号仍能聊天。证据见 `.audit/verify-koi/run-JUfp3k/` 的 `runner-selected-scope.png`、`runner-workspace-scope.png`、`runner-mobile.png`、`runner-mobile-complete.png`、`runner-runner-flow.ts.stdout`。
- macOS Apple Silicon 的 Runner 1.2.0 本机构建，校验 SHA-256 后从 `.pkg` 解出运行。Codex 全空间和 Claude 单仓库各一次交互批准，均未输入项目 UUID。新建项目仅前者获得权限；后台执行、手动执行、工作树保护、替换范围、续期与撤销通过。日志 `.audit/scope/package-final/recheck.log`。四种引擎均为合成子进程，未访问真实模型或账号，不代签 AC-RUN-24。
- 角色变更至下次心跳间，旧路由曾仍可选；修复后立即拒绝。暂停所有者或降低审批人权限后，心跳不再扩展范围。对照 `.audit/scope/role-red.log`、`role-fixed.log`、`suspend-red.log`、`suspend-green.log`。从 `5f186cf` 合成库升级及二次迁移保留旧绑定 ID，不包含新增项目。隔离 PostgreSQL 上 `pnpm check` 通过，37 个文件、232 项、0 跳过，见 `.audit/scope/check.log`。

## 工作项讨论中的 Bot 工作结果

2026 年 12 月 24 日，M2.3、B4（AC-10、AC-26 子项）。[复验步骤](../../.agents/skills/verify-koi/features/bot.md#bot-自动路径)。

- Chromium 配合安装包解出的 Runner 1.1.7 和合成 Codex 子进程。相同指派流程下，旧版 `submissions=1 threadResults=0`，修复后 `submissions=1 threadResults=1`。改派后仍显示原 Bot，其他工作项不显示该结果，人类交付不标为 Bot。对照 `.audit/thread/` 中的 `red.log`、`green.log`、`red/thread.png` 和 `green/thread.png`。未调用外部模型。
- `verify-koi` 的 `run-FgYkjt` 完成 `doctor`、`drive bot`、`drive board` 和清理。打开详情时收到两版交付，第一版需修改，第二版待评审。结束执行和刷新均未增加结果或评论。回复第二版后核对引用内容和 REST 回读的交付 ID。桌面与 390 × 844 截图见 `.audit/verify-koi/run-FgYkjt/` 中的 `bot-thread.png`、`bot-thread-mobile.png`。
- 专项 35 项通过。隔离 PostgreSQL 上 `pnpm check` 通过，35 个文件、214 项、0 跳过。

## 指派后的单次执行

2026 年 12 月 24 日，B4、R3、R5、R7（Q326，AC-BOT-08、11 和 AC-RUN-09、14、21 子项）。[复验步骤](../../.agents/skills/verify-koi/features/runner.md)。

- Chromium、安装包解出的 Runner 1.1.7、合成 Codex 子进程。无项目时聊天可用，不能处理工作项。保存隔离临时目录，设备确认项目后，旧版对已就绪的待接受工作项仍拒绝执行。新版网页确认一次，Bot 领取后变为 `accepted`，仅一次主执行，结果 `succeeded`，交付待评审。未使用 Bot 令牌预接单。对照见 `.audit/assignment/red/result.png`、`verified/mapped.png`、`verified/delivery.png` 和 `verified.log`（均在 `.audit/assignment/`）。
- `verify-koi` 的 `run-jWXjLv` 完成 `doctor`、`drive runner`、`drive bot` 和清理。验证取消、版本过期、设备撤回项目授权时均未接单，恢复后只领取一次。独立安装包探针覆盖既有已接受工作项的后台和手动执行。未调用外部模型。
- 专项 31 项通过。首次全量检查的隔离源码副本没有 Git 基线，7 项工作树相关测试失败。保留 Git 基线后，在独立 PostgreSQL 上 `pnpm check` 通过，35 个文件、214 项、0 跳过。

## Codex HTTPS 与诊断超时 · Runner 1.1.7

2026 年 12 月 24 日，R3、R7（AC-RUN-08、21 子项）。macOS ARM64，Codex 0.173.0。[复验步骤](../../.agents/skills/verify-koi/features/runner.md#macos-https-与超时上报)。

- 1.1.6 的回环 HTTP 验证未覆盖系统 TLS。用隔离 HOME、合成配置和只转发 TLS 握手的本机测试代理检查有效公共证书。旧策略和仅开放一个系统服务的两组对照均出现 `waiting for network`。Codex 同时能查询 `com.apple.SecurityServer` 和 `com.apple.trustd.agent` 后握手成功。代理不向外转发 HTTP 正文。独立测试确认不能读取工作区外的合成文件。1.1.7 安装包访问不可信本地 HTTPS 服务时没有发出 HTTP 请求，终端输出 `MODEL_NETWORK`。
- Chromium 真实点击，安装包解出的 Runner 配合原生 Codex。模拟端点保持流未完成，另对结果上报注入三次 HTTP 503。1.1.6 显示已过期；1.1.7 在执行超时后报告失败。四次上报只对应一次模拟模型请求。恢复后手动发起第二次测试通过。503 是故障注入结果，不能据此推断原设备的错误码。
- `pnpm check` 通过，35 个文件、214 项、0 跳过。`verify-koi` 的 `run-AAkA1f` 完成 `doctor`、`drive runner` 和清理。回环探针、四引擎模拟子进程探针、安装包校验通过。证据在 `.audit/timeout/` 的 `https-test.log`、`https-green.log`、`badcert.log`、`red.log`、`green.log`、`red-result.png`、`green-result.png`、`green-recovered.png`。未在目标 Mac 上安装或调用用户模型，未公证、未发布。

## 配对心跳与 Codex 隔离测试 · Runner 1.1.6

2026 年 12 月 24 日，R1、R2、R3、R7（AC-RUN-03、04、06、07、08、21 子项）。macOS ARM64，Codex 0.173.0，真实终端、Chromium、安装包解出的 Runner 和合成账号。[复验步骤](../../.agents/skills/verify-koi/features/runner.md#交互配对与-codex-真实测试)。

- 保持服务提示未回答，在 Web 接入 Agent。123 秒后 1.1.4 进程仍在，但设备离线且无本机分配；1.1.6 在线、心跳推进并收到一个未批准的 Agent。批准后核对账号已确认。慢扫描的首次心跳不接单。
- 1.1.4 的隔离执行在同步 macOS 托管偏好时退出，真实测试失败，回环端点零请求。1.1.6 在 Codex 沙箱下发出一次请求，纯文本 `OK` 和 JSON 摘要两组均通过。附加文本仍失败且终端不含正文。七种合成认证在隔离模式下分别通过回环请求核对。旧版服务端状态不含那台设备的具体退出原因。
- `pnpm check` 通过，35 个文件、211 项、0 跳过。`verify-koi` 的 `run-zplSqW` 完成 `doctor`、`drive runner` 和清理。独立安装包探针通过四个模拟引擎、对话、派发、工作树保护、续期和撤销。未在目标 Mac 上安装、调用外部模型、安装用户服务、公证或发布。
- 本机证据位于 `.audit/heartbeat/red2.log` 和 `.audit/live-test/`。对照 `red-result.png`、`green-result.png`、`negative-result.png`，另见 `heartbeat.log`、`confirmed.log`、`json.log`、`gate.log` 和 `packaged.log`。不提交运行产物。

## 跨版本新建工作项

2026 年 12 月 24 日，M1.3、M2.2（AC-04、AC-06、AC-07 子项）。局域网入口的 `Detail-U4iaY2T4.js` 曾返回 404。用旧构建清单复原资源，核对所有文件名及重复构建的 SHA-256。修复后，原地址返回 200，HTTPS 获取的旧版与当前资源都和本地文件一致。

- 在 Chromium 隔离实例中先打开旧版，重建后才点击新建。清空目录的对照组复现相同文件的 404，未发送创建请求。默认构建保留旧文件后，无需刷新即可创建 `WEB-1`，仅一次 POST，REST 回读 ID、标题一致。刷新后使用新版模块。另移走当前模块验证刷新提示，无自动重载、无请求重放。
- `pnpm check` 通过，35 个文件、206 项、0 跳过。新增构建回归测试覆盖失败构建、重复构建、旧模块内容和过期清理。`verify-koi` 的 `run-T9qfot` 通过 `doctor`、`drive board` 和清理。`ORB-8` 切到评审中后，REST 和 CLI 均回读版本 2。
- 本机证据位于 `.audit/web-update/`，截图为 `exact-red.png`、`legacy-saved.png` 和 `fallback.png`。浏览器测试使用合成工作项，未向局域网业务库写入数据。

## Codex 原生提供商选项 · Runner 1.1.4

2026 年 12 月 24 日，R2、R3、R7（AC-RUN-05、06、07、08、20、21 子项）。macOS ARM64，Codex 0.173.0，隔离 HOME 与合成凭据。仅增加 `query_params` 即可使 1.1.3 从 `ready` 变成 `PROVIDER_OPTIONS`。同一设备配对和包含请求头、查询参数、未知选项的配置下，1.1.3 `connect` 被拒绝，1.1.4 安装包中的程序 `run` 后变为 `ready`，浏览器可选择并接入，未授予本机执行权限。

- `pnpm check` 通过，34 个文件、205 项、0 跳过。`verify-koi` 的 `run-OkrSX2` 完成 `doctor`、`drive runner` 和清理。安装包校验及四种模拟子进程探针通过，未公证、未发布。
- 真实 Codex CLI 仅可连接指定回环模拟服务。本机登录、专用环境变量、默认 API 密钥、内嵌令牌、认证命令、匿名和自定义授权头七组均匹配预期路径、查询、请求头和认证。交互拒绝无授权，地址更改后旧指纹被拒。未调用外部模型，未在目标 Mac 上实测。
- 本机证据位于 `.audit/codex-native/`，截图为 `before.png`、`after.png`、`confirm.png`、`attached.png`。局域网入口及接入组件与新构建一致。未在当前入口复现旧版更新工具提示。

## Codex 自定义提供商 · Runner 1.1.3

2026 年 12 月 24 日，R2、R3、R7（AC-RUN-05、06、07、08、20、21 子项）。macOS ARM64，Codex 0.173.0，隔离 HOME 与合成凭据。使用同一份 Responses 提供商配置和设备配对，1.1.2 拒绝，1.1.3 重连后显示 `ready`。浏览器完成接入，未授予本机执行权限。交互审批仅展示服务来源，拒绝后无授权；更换服务路径后旧指纹失效。

- `pnpm check` 通过，34 个文件、200 项、0 跳过。`verify-koi` 的 `run-KBoUT7` 完成 `doctor`、`drive runner` 和清理。安装包校验及四种模拟子进程探针通过，未公证、未发布。
- 用外层网络沙箱限制为指定回环端口，运行真实 Codex CLI 和合成 Responses 服务。合成本机登录、专用 `env_key` 和 `CODEX_API_KEY` 均命中预期路径并匹配合成凭据。未访问外部模型或读取用户配置，未在目标 Mac 上实测。
- [复验方法](../../.agents/skills/verify-koi/features/runner.md#codex-被标为-unsupported)。本机 `.audit/codex-provider/` 中的 `before.log`、`after.log`、`loop.log`、`approve.log`、`web.log`、`after.png`、`attached.png` 分别记录扫描对照、请求路由、审批与接入。

## Codex 发现修复 · Runner 1.1.2

2026 年 12 月 24 日，R2、R7（AC-RUN-05、06、07、21 子项）。macOS ARM64 上用同一 Codex CLI 0.173.0、隔离 HOME 与合成数据对照。Runner 1.1.1 将显式内置提供商和未选中的配置误报为 `unsupported`。1.1.2 下无凭据为 `login`，合成本机登录通过后可选择，仍需确认授权。自定义提供商、无效 TOML、过宽的登录文件权限分别给出不同本机原因。未读取用户配置，未调用模型，不能据此判定其他设备的失败原因。

- `pnpm check` 通过，34 个文件、185 项、0 跳过。`verify-koi` 的 `run-88PS6U` 完成 `doctor`、`drive runner` 和清理。独立安装包校验及四种模拟子进程探针通过，未公证、未发布。
- [复验方法](../../.agents/skills/verify-koi/features/runner.md#codex-被标为-unsupported)。本机 `.audit/codex-unsupported/` 的 `before.log`、`after.log` 记录扫描对照；`web.log`、`blocked.png`、`after.png`、`confirm.png` 记录复用配对后的状态和授权边界。

## Runner 优先接入

**2026 年 12 月 24 日。R0–R8 主流程已在隔离环境运行，R9 本地复验通过，AC-47 不放行。** 本节记录[接入切片](../roadmap/implementation-plan.md#runner-接入重构切片)中实际验证的子项，不表示 [AC-RUN-01–24](../prd/runner-acceptance.md) 整项签收。旧配置不自动转换，没有清空用户实例。

- 使用独立 PostgreSQL 18 执行新增迁移。`pnpm check` 通过，34 个测试文件、157 项通过、0 跳过。工作树未提交，用构建摘要标识候选版本。
- [verify-koi](../../.agents/skills/verify-koi/SKILL.md) 执行 `run upgrade bot recovery board jira delivery mobile runner`。`run-X2xT63` 八个场景全部通过，`audit` 核对 35 张 PNG（10 张接入流程）、恢复重启、业务回读和清理，输出 `localEvidence: true`、`release: false`。证据只在本机 `.audit/verify-koi/`。
- `run-1kkV5t` 在另一临时实例上执行[独立 Runner 探针](../../.agents/skills/verify-koi/features/runner.md#独立-runner-探针)。两轮构建摘要均为 `d9cd86cf6160439f5cec36dc3b8adf109fb15bd6ff340bb8689d974beb13168d`。使用真实 macOS ARM64 独立可执行文件，四个引擎均为临时编写的模拟子进程。签名完整性、安装包和归档校验和通过，并非公证或正式发布。两轮临时实例均已清理。

| 范围 | 实际验证 | 证据或复现入口 |
| --- | --- | --- |
| R0 · 01–02 | 单归属、跨空间拒绝、并发重复接入只有一个 Agent、分项批准、撤销账号不误伤另一个 Bot | [数据库约束](../../apps/api/bots/routing/onboarding/placement.test.ts)、[授权和队列](../../apps/api/bots/chat/queue/queue.test.ts) |
| R1–R2 · 03–06 | 配对、重放拒绝、续期中断恢复、吊销、受限目录发现、配置变化及过期缓存拒绝；macOS 前台执行 | [CLI](../../apps/runner/cli.test.ts)、[发现](../../apps/runner/discovery.test.ts)、`runner-settings.png` |
| R3–R4 · 07–12 | 本机批准前禁止执行；测试须主动确认；第 20 次后台 Run 后拒绝第 21 次，不影响主动聊天；默认、消息级选择、硬性指定和不同 Bot 隔离 | `runner-approval.png`、`runner-capabilities.png`、`runner-grants.png`、[队列与额度](../../apps/api/bots/chat/queue/queue.test.ts) |
| R5 · 13–15 | 只同步已发布文件；专属指令仅送达目标 Agent；冲突不覆盖；非项目聊天；本地托管克隆、快照和隔离工作树保留原始修改；拒绝未授权或并发直写 | [工作区](../../apps/runner/workspace.test.ts)、[独立探针](../../tooling/packaged-onboarding.ts) |
| R6 · 16–19 | 多级暂停、本机拒绝优先、等待解除和取消、拒绝迟到回复、失效凭证不能续期；导出及保守清理 | [设备控制](../../apps/runner/cli.test.ts)、[接入回读](../../tooling/runner-flow.ts) |
| R7 · 20–21 | 桌面三步、移动唯一候选直达确认、草稿重载、过期审批拒绝、分场景就绪和设备详情 | `runner-select.png`、`runner-profiles.png`、`runner-confirm.png`、`runner-mobile*.png` |
| R8 · 22–23 | CLI 交互和脚本、MCP stdio 按需申请、不能自批、REST 与 Web 回读、撤权后不得继续分配 | [CLI 测试](../../apps/cli/onboarding.test.ts)、[MCP 测试](../../apps/mcp/onboarding.test.ts)、`runner-runner-flow.ts.stdout` |
| R9 · 24 | 同版合成回归与模拟进程通过；真实环境受阻 | Codex CLI、Claude Code、Gemini CLI、OpenCode 四者的真实登录、执行、提交和取消均没有单独授权；未用模拟替代 |

**尚未覆盖或未完成**：没有安装用户后台服务，未实际运行 Linux AMD64/ARM64、Intel Mac 或容器，未实测两台物理设备切换、长时间断网后的接续与外部副作用去重。公开 HTTPS 克隆没有联网实测，未接入私有托管 Git 认证。当前自动策略限于已授权配置的可用模型；未实现跨提供方按任务优化、完整计费告警、自动换机向导或诊断日志保留期的全量核验。非空工作成果需人工交接。仍须独立的真实环境、授权及发布审查。

## 平台托管 Bot 与空间自动化

**2026 年 12 月 24 日。B1、M6.3；AC-33、AC-36、AC-BOT-29 部分。** 见[统一规则](../automation.md#平台托管-bot-的统一规则)与[复现步骤](../../.agents/skills/verify-koi/features/bot.md#bot-自动路径)。

- 在临时 PostgreSQL 上 `pnpm check` 通过，25 个测试文件、110 项通过、0 跳过。旧库校验按迁移前的列集对比原值，新增归档标志和生效时间单独检查。旧版创建通知规则继续使用原有默认收件人，新版要求显式选择。
- [verify-koi](../../.agents/skills/verify-koi/SKILL.md) 的 `run mobile upgrade bot recovery board jira delivery` 在同一构建 `3c38be9ee7acc5b4…` 通过。`audit` 核对 25 张截图和 `CLEAN`，其中 `bot-automation.png`、`bot-automation-history.png` 记录设置与执行历史。证据只保留在本地。
- 合成空间的普通目录计数为零。项目设置仍可查到原业务身份。跨空间读取和普通成员写入被拒绝，浏览器确认只读。项目暂停和空间暂停可叠加。撤回评论许可后，既有规则执行失败、评论为零；授权后手动重试恰好写入一条 `@automation` 评论。编辑、归档至规则版本 5 后，版本 1 的历史仍可读。
- 本轮未覆盖全部动作组合、真实外部委派、独立设备访问或生产发布，不代表 AC-47 放行。

## Bot 重构本地验证

**2026 年 12 月 23 日。B1–B8 的主流程在新建 v2 空间可用。B9 本地演练通过，AC-47 不放行。** 旧空间不自动切换。下表按[实施切片](../roadmap/implementation-plan.md#bot-重构切片)记录实际执行的子项。编号对应[专项验收](../prd/bot-acceptance.md)，不代表该行全部通过，也不沿用旧版 AC 结论。

在临时 PostgreSQL 上执行 `pnpm check`，格式、静态分析、模块边界、类型、测试和构建全部通过。25 个测试文件，110 项通过，0 跳过。使用 [verify-koi](../../.agents/skills/verify-koi/SKILL.md) 构建并运行 API、Worker、CLI、MCP 和 Chromium，使用合成数据。以下三轮的服务端、Web 和 SQL 构建摘要均以 `777f82b44306cb64` 开头，均记录 `CLEAN` 且临时目录已删除。

1. `verify.mjs run upgrade bot recovery board jira delivery mobile` 同一实例七项通过。`verify.mjs audit run-XXXXXX` 核对运行记录、重启、业务回读和 23 张截图，返回 `localEvidence: true`、`release: false`。其中 12 张是新模型，3 张是升级预检，8 张是旧版回归。后四个场景只证明 v1 未在这些路径上回退。
2. `verify.mjs load` 和 `verify.mjs import-scale` 各用新的临时库。实测见下表。复现时使用[独立容量命令](../../.agents/skills/verify-koi/features/bot.md#合成负载预检)，不要改用开发库。

每轮证据在本机 `.audit/verify-koi/run-…/`。从 `run.jsonl` 核对版本、实例、命令和清理。按[自动路径](../../.agents/skills/verify-koi/features/bot.md#bot-自动路径)查看 `bot-*.stdout`、PNG 和恢复回读；按[归档规则](../runbook.md#验证产物)保管，不提交运行目录。

| 切片 · AC-BOT | 本地观察结果 | 尚缺的实现或验证 |
| --- | --- | --- |
| B1 · 01、02、24、25、29 | 模板启用后可从看板指派，MCP 接单后 REST 回读。草稿和自动化 Bot 不可指派，同名跨空间隔离，无配置不能开工。Jira 预演不建身份，确认后核对草稿和负责人 | 改名保护期边界、全量维护权及历史提及矩阵、真实迁移对账 |
| B2 · 03、04、19 | Web 审批 `SOUL.md` 至版本 2。CLI 两份工作目录验证拉取、推送、冲突、符号链接拒绝、回退，MCP 回读 | 两台真实 Runner、完整人格表单往返与受限目录矩阵 |
| B3 · 07–10、27 | 配置版本、独立设备配对、绑定、路由预览、预算和撤权。构建后的空闲 Runner 实际配对上报 | 真实引擎、物理设备和隔离执行环境；未验证全部登录模式和自动故障切换 |
| B4 · 11、17、18、22、28 | 并发领取只发一份租约，Run 凭证不能列 Bot，结束后失效。核对指导、审批、检查点接续、迟到拒绝和返工 | 全部停止范围、真实跨设备交接和外部进程终止。平台批准记录不证明外部工具执行受控 |
| B5 · 14–16、18 | 会话、流式回复、撤回与重连、消息转工作项、代办权限检查 | 聊天附件、历史搜索和固定、多种转化目标及跨会话转发权限 |
| B6 · 03–06、26 | 有效项目记忆进入执行，个人记忆被排除；技能审批与回滚。恢复旧备份后保留有效记录，已删除原文未复活 | P0–P6 语义冲突处理、按引擎计量上下文、自动整理与跨引擎实测 |
| B7 · 08、11–13、23、29 | Worker 执行周期检查、额度拒绝、主辅汇总和无进展暂停恢复。迁移历史触发 0 次规则动作，新建工作项触发 1 次 | 所有回环上限的端到端复验、断联重算、实际与估算成本对账 |
| B8 · 19–21 | Bot 中心、模板、引导、我的工作和移动工具审批。REST、CLI、MCP stdio 和 HTTP 回读同一待处理，重复决策被拒绝 | 完整四级诊断、跨设备引导进度和 v2 四条无 Web 交付路径 |
| B9 · 24–30 | 七份旧 SQL 基线的合成副本升级，核对过期拒绝、回滚、重试、四条映射和漂移拒绝。真实备份恢复到另一临时库，核对附件字节、遗忘重放和旧凭证失效。另重启原实例 API 和 Worker，回读 Bot、Home 和指派 | 未在线切换恢复库。真实 Jira Cloud／Data Center 的 CSV／API 四组合、双引擎、物理多设备和独立团队综合验收受阻；未完成同版全量复验 |

### AC-46 合成负载预检

Apple M2、24 GiB、macOS arm64、Node 26.15.1、PostgreSQL 18.7、本机回环和临时数据目录。一个空间含 100 名人类成员（1 个登录账号）、100 个普通 Bot、300 个 Agent 配置、10,000 个 Home 文件、100,000 个工作项和 1,000,000 条历史消息。通过普通应用角色批量写入合成基线。100 个合成设备配对并上报，采样前后均有 50 个活跃 Run 和 50 个流式会话，不运行模型。

[负载脚本](../../tooling/bot-load.ts)通过真实服务预热 40 次，失败 0 次。8 并发测量 400 次 API 请求，同时测量 50 次流式消息追加和 50 次关联事件。`load.stdout` 保存环境、查询集、逐次耗时、失败和前后计数。

| 操作 | 样本 | P95（ms） | 最大（ms） | 失败 |
| --- | ---: | ---: | ---: | ---: |
| 工单读取 | 160 | 10 | 19 | 0 |
| 工单更新 | 40 | 20 | 27 | 0 |
| 搜索 | 40 | 236 | 308 | 0 |
| Bot 详情 | 80 | 9 | 18 | 0 |
| 活动列表 | 80 | 69 | 209 | 0 |
| 消息追加至接收方 API 回读 | 50 | 193 | 221 | 0 |
| 工单更新请求发起至 SSE 接收 | 50 | 694 | 694 | 0 |

[合成 Cloud CSV](../../tooling/import-scale.ts) 首轮新增 10,000 项，耗时 133.286 秒；次轮新增 0 项、跳过 10,000 项，耗时 101.832 秒。每轮均分页回读 10,000 项，逐项核对 9,000 条父子关系，失败和冲突均为 0。计时含预演、确认、轮询和回读。详见 `import-scale.stdout`，轮询进度在 `import-scale.stderr`。

搜索是本轮最慢的常规 API。短时单机采样不证明持续负载能力。SSE 从请求发起计时，不是数据库提交点；消息通过接收方读取接口核对，不是浏览器绘制时间。未完成全部查询变体、扩大负载和[正式参考环境验收](../prd/acceptance-criteria.md#performance)。

## 旧版验收摘要

**2026 年 12 月 22 日，结论：可本地试用，M8 不放行。** 这是基于现有工作树的新实现，未推送或部署。[验收原文](../prd/acceptance-criteria.md)保留全部发布标准。这里的“通过”仅用于已完整执行的本地场景。“未运行”表示整项还缺步骤，已验证的子项列在右侧；“受阻”指外部资源不能满足，“失败”指放行条件未满足。

2026 年 12 月 23 日，项目更名为 `koi`。已更新构建清单，重跑统一检查和浏览器回归，核对 Web、CLI、MCP 和 OpenAPI 名称。其余验收结论沿用 12 月 22 日的记录。

[打开 12 张截图](../screenshots/index.html) · [koi 登录页](../screenshots/koi.png) · [项目看板](../screenshots/board.png) · [工作项](../screenshots/issue.png) · [移动评审](../screenshots/mobile.png) · [Jira 预览](../screenshots/jira-preview.png) · [Jira 结果](../screenshots/jira-completed.png) · [导入后指派 Agent](../screenshots/jira-agent.png) · [复现说明](../runbook.md)

47 项中，23 项本地通过，14 项尚未完整执行，9 项受阻，1 项失败（AC-47 发布门槛）。[实施计划](../roadmap/implementation-plan.md)中的每项任务通过 AC 编号关联下表。已知功能缺口包括独立状态类别配置、跨项目共用迭代、全部管理操作的高风险确认和内网 Data Center 的受控 API 通道。

## 环境和证据

以下是指定日期的验收摘要，不是当前分支的实时测试结果。链接指向复现脚本、步骤和精选截图，不依赖本机日志。复跑见[验证步骤](../runbook.md#验证)和 [verify-koi 功能地图](../../.agents/skills/verify-koi/features/README.md)。构建校验值、原始输出和临时截图按[验证产物规则](../runbook.md#验证产物)保存，不随源码提交。

- macOS ARM64，Apple M2，24 GiB，Node 26.15.1，pnpm 10.22.0，PostgreSQL 18.7。仅使用隔离库、合成数据和本地回环连接。没有使用用户现有站点、模型账号或私人仓库。浏览器脚本使用 Chromium，移动端为 390 × 844 视口，不是实体手机。
- [统一检查](../runbook.md#验证)含 37 项测试，0 跳过。执行时注入了普通运行角色的 `DATABASE_URL` 与 `MIGRATION_TEST_DATABASE_URL`。另跑了 [HTTP 回归](../../tooling/verify.ts)、[补充场景](../../tooling/scenarios.ts)、[浏览器写入](../../tooling/web-write.mjs)、[四条交付路径](../../tooling/entries.ts)、[远程 MCP](../../tooling/remote.ts)、[运行端连接](../../tooling/transport.ts)、[协作团队](../../tooling/team.ts)、[备份恢复](../../tooling/restore-check.ts)。浏览器日志中的 401 是登录前探测，404 是专门添加不存在的成员。
- 构建后的 API 和 Worker 在独立候选库实测。空库首次应用 6 份 SQL 后重复迁移，再升级第 7 份结构文档迁移；恢复至独立新库后重复运行。Better Auth 表由其迁移器管理。所有可选外部真实服务均未用于本次验证。
- 10,000 条 CSV 预检在最后的结构文档迁移之前运行，不能当作最终同版认证。100,000 条工作项预检、主要 HTTP、浏览器、跨入口、结构文档、备份及构建验证已在更新后重跑。

## M0–M3　工作空间、项目与迁移

| 编号 | 结果 | 实测或缺口 |
| --- | --- | --- |
| AC-01 | 受阻 | 冻结安装、各入口构建及原生健康检查通过。没有 Docker，未跑 Compose。 |
| AC-02 | 未运行 | 空库迁移、升级、重复运行、模块边界反例与契约测试通过。未在远端 CI 故意引入不兼容变更。 |
| AC-03 | 通过 | 注册人类、空间、团队、项目、Agent。默认无业务角色；只授一个项目后，既有与新建的其他项目不可见。 |
| AC-04 | 通过 | 人类只填标题，Agent 用 CLI 和 MCP 读写同一 ID；版本 1 → 2 → 3，旧版本被拒。REST 和 Web 同时核对最终标题，浏览器详情请求读到第 3 版。 |
| AC-05 | 通过 | 普通连接 A/B 复用、缺少上下文、同名编号、跨租户关联、维护者签发被拒。使用两边首个同名编号而非手工分配第 123 号。 |
| AC-06 | 通过 | 实测 CRUD、Epic、父子、跨项目依赖与就绪变化。拒绝父子成环、依赖成环、显式联合等待成环及引入死锁的工作流变更。子项完结不关闭父项。 |
| AC-07 | 未运行 | 类型工作流、目标角色和要求可配置，非法转换测试通过。独立状态类别配置、同列拖动及多视图持久化未完全验收。 |
| AC-08 | 通过 | [跨页测试](../../tooling/filter-browser.ts)先确认目标不在前 500 条。用中英文、组件、数值字段和标签找到第 501 条，重开已保存的排序、分组和显示字段。管理员匹配 2 条，受限成员仅 1 条，私有筛选器不可见。 |
| AC-09 | 通过 | 试运行不变更工作项；改动范围拒绝旧确认；混入无权目标后回读证明整体回滚。 |
| AC-10 | 通过 | Web 评论并上传附件，核对下载字节与撤权拒绝。回复和提及均有实测，时间线有 2 条评论，读完收件箱后责任人仍为空、决策仍待处理。 |
| AC-11 | 未运行 | 实测两版文档持久化及过期写入拒绝；Markdown 交换、表格代码及引用有测试。两级知识库的富文本切换和全部附件引用往返未认证。升级前正文在下次编辑前回退至 Markdown。 |
| AC-12 | 通过 | 项目内验证待办排序、进入 A、关闭后迁入 B、禁止回到已关闭迭代、关闭 B 退回待办。逐项回读 3 次迁移、组件、发布、60 分钟投入；报表另有浏览器与汇总测试。工作项只有一个当前迭代字段。跨项目共用迭代尚未实现。 |
| AC-13 | 受阻 | 两类合成 CSV 和重复列测试通过；非获授权站点的实际导出。 |
| AC-14 | 受阻 | 两类 API 的解析和拒绝、附件重试用模拟响应；没有真实站点。网络边界拒绝私网地址。 |
| AC-15 | 通过 | [来源身份与冲突](../../tooling/migration-behavior.ts)核对 JRA-1 原工作项不变、新项 JRA-2 保留来源编号与 URL。未匹配报告人只保留署名，成员数不变，已映射机器人指向现有 Agent。 |
| AC-16 | 通过 | 合成样本的试运行、附件失败重试、本地冲突、关系恢复与重导去重通过。另见[万条预检](#性能预检)。 |
| AC-17 | 通过 | 启用创建、指派、更新三条真实平台规则后导入。数据库核对 1 条审计汇总，普通事件、作业、通知、运行、规则历史与投递均为 0。明确启用后新编辑触发 1 次评论规则；[脚本](../../tooling/migration-behavior.ts)未配置外部目标。 |
| AC-18 | 通过 | [CLI](../../tooling/scenarios.ts)、公开 REST 和 Web 分别跑通合成 CSV 的预览、确认、查询及报告。导入后继续排期并更新状态；Web 中 JRA-22 → ORB-18，排入 Sprint 12 并指派给 Atlas，Agent 独立接受后回读。 |

## M4–M6　执行、交付与运行端

| 编号 | 结果 | 实测或缺口 |
| --- | --- | --- |
| AC-19 | 通过 | 覆盖能力、容量、资格过滤、有解释的推荐及拒绝理由。 |
| AC-20 | 通过 | 独立凭证并发认领只有一方成功；同键重试无重复，未就绪开工被拒。 |
| AC-21 | 通过 | 续租和模拟失联后重启，旧心跳及交付拒绝；责任和租约分开。 |
| AC-22 | 通过 | 授权文档、隐藏依赖、预算续取与新修订确认有数据库测试及 HTTP 回读。 |
| AC-23 | 未运行 | 检查点、阻塞、恢复及独立目录会话测试通过；未用真实外部模型新会话恢复。 |
| AC-24 | 通过 | 交接拒绝和接受分别验证；接替后旧执行被取消，接收者能开工交付。 |
| AC-25 | 通过 | 同一成果验证两项标准；拒绝未授权豁免，测试批准、过期、撤销。 |
| AC-26 | 通过 | 要求修改、重提、自批拒绝、旧版评审失效、阻塞未清不能完结均有回归。 |
| AC-27 | 通过 | 独立 Agent 与人类的请求、响应、交接、评审和收件箱处理分离。 |
| AC-28 | 通过 | CLI、MCP、REST、混合接续各自完成真实外部临时文件与 Node 测试、检查点、遇阻、恢复、提交和请求评审。未使用内部数据库补写交付。 |
| AC-29 | 未运行 | 配对、WebSocket、环境过滤、单次领取、撤权及真实 Git 工作树隔离通过。2026 年 12 月 23 日，M6.1 [模型认证](../../apps/runner/README.md#model-authentication)在隔离实例用同一绑定依次验证无密钥本地模式、API Key 模式和已存密钥时切回本地模式。合成子进程确认凭证不混用，三次回读均为调度完成、执行成功且有对应提交。[启动检查](../../apps/runner/auth.test.ts)覆盖不安全目录和混合绑定。Linux 默认沙箱与生产绑定端到端待验。 |
| AC-30 | 受阻 | 2026 年 12 月 23 日，M6.1 [Runner 终端日志](../../apps/runner/README.md#reading-the-terminal-log)在隔离实例使用合成子进程验证：接单、开工、检查点、心跳续约、提交及结束均有日志，API 回读调度和执行状态、交付记录一致。[单测](../../apps/runner/progress.test.ts)覆盖拒绝、执行失败、停止和敏感信息过滤。未启动真实 Codex 或 Claude Code 模型。 |
| AC-31 | 受阻 | 四个真实平台身份通过 API 并行完成两子项、交接、第三方评审、唤醒与父项独立验收；并非四个自主模型。 |
| AC-32 | 未运行 | SSE 离线两条按序补读、重复调度保护通过。过期游标、乱序提交与长期断线组合待测。 |
| AC-33 | 未运行 | 创建、通知、循环暂停、撤权及重试有回归；触发器 × 动作全矩阵未完整执行。 |
| AC-34 | 受阻 | GitHub 按需同步、按 SHA 关联 Checks 的测试为模拟结果。无真实仓库连接。 |
| AC-35 | 受阻 | 签名、重复接收、过滤、失败重试和重放通过本地测试，外部投递目标未授权。 |
| AC-36 | 未运行 | Agent、执行和运行端停止、暂停规则及过期结果拒绝有证据；外部进程物理终止无法实证。 |

## M7–M8　安全、运维与放行

| 编号 | 结果 | 实测或缺口 |
| --- | --- | --- |
| AC-37 | 通过 | 项目与空间授权、个人与 Agent 身份、凭证轮换、只读执行、限时豁免和撤权测试通过。 |
| AC-38 | 未运行 | 已回读撤权后的搜索、附件、事件、记录及上下文，普通角色不能改审计。外部队列实时撤权矩阵未完全验证。 |
| AC-39 | 未运行 | 实现批量和删除的服务端确认、独立审计和请求 ID。高风险策略尚未覆盖每项管理操作；未对自由文本做全面秘密识别。 |
| AC-40 | 未运行 | 中文/英文、深色/浅色、快捷键、运行状态、CLI 和登录有本地验证。引导跳过与完整无障碍检查未实证。 |
| AC-41 | 未运行 | Chromium 窄屏已操作临时权限批准与拒绝、决策、评审、停止并回读；不是实体移动设备的完整求助流程。 |
| AC-42 | 受阻 | 有 Dockerfile 和 Compose；缺两种 Linux 架构实机启动与持久化证明。S3 为可选后端，未实连。 |
| AC-43 | 通过 | [恢复校验脚本](../../tooling/restore-check.ts)核对演示空间 20 个工作项、4 条来源映射、9 个成员、87 条审计、20 个文档版本，另逐行核对隔离库全部 32 条项目角色和 27 份附件字节。原库从 6 份迁移升级到 7 份，独立恢复库再执行两次均无变动。 |
| AC-44 | 受阻 | 需要未参与开发的团队、授权项目和真实模型。 |
| AC-45 | 未运行 | OpenAPI 操作索引含 107 条 HTTP 路由，94 个客户端操作的方法和路径均可匹配；CLI、MCP 两种传输和跨入口核心流程通过。路径匹配不等于请求与响应语义完整认证。 |
| AC-46 | 未运行 | 下方为发布规模的本地合成预检。未完成正式参考环境和扩大负载测试。 |
| AC-47 | 失败 | 前置场景仍有受阻与未运行项，不能放行。 |

## 性能预检

[负载脚本](../../tooling/load.ts)。负载为一个空间、10 万工作项、1 名人类账号加 99 条合成人类成员、100 个 Agent、100 个配对 WebSocket 客户端、50 次活跃执行。8 并发，40 次预热，400 次记录。客户端在同机回环网络，读写由单一管理员发起。50% 单项读取、20% 项目、10% 成员、10% 更新、10% 查询。按最近秩计算 P95，保留失败行。

| 请求 | 次数 | 失败 | P95 |
| --- | ---: | ---: | ---: |
| 普通 API | 360 | 0 | 6.9 ms |
| 查询 | 40 | 0 | 170.3 ms |

[实时通知](../../tooling/stream.ts)独立测试从请求开始到收取 SSE，非数据库提交点计时。10 次串行，断线期间 2 条事件均补读。[万条迁移](../../tooling/import-scale.ts)首次 10,000 新增、重导 10,000 跳过，逐项核对 9,000 条父子关系，两次均无失败或冲突。批量迁移最初因每轮只取一个队列任务积压，现按批取并限制单空间连续处理时间。正文搜索当前采用 SQL 子串过滤，数据扩大后存在扫描成本。短样本、同机网络和脚本化连接不能说明真实多用户长期负载达标。

## B0 数据与契约预检

2026 年 12 月 23 日，使用 Node 26、PostgreSQL 18 和 Chromium 在隔离副本执行 `pnpm check`（54 项通过，0 跳过）和 `.agents/skills/verify-koi/verify.mjs run upgrade board jira delivery mobile`（五个场景通过）。复现见 [B0 操作步骤](../runbook.md#bot-升级预检)和[验证场景](../../.agents/skills/verify-koi/features/upgrade.md)。旧版四场景只证明 v1 回归。

| 范围 | 已观察到的结果 |
| --- | --- |
| AC-01、02、05，AC-BOT-24 部分 | 原七份 SQL 创建的合成库包含两个空间。跨空间成员建议拆分，按系统 ID 识别系统成员，同名普通成员不误判。归档、暂停、资料缺失、维护者缺失、孤立引用和派发租约均单独检查。普通成员、Agent、被拒绝访问项目的管理员无法读取受限身份事实。 |
| AC-43，AC-BOT-26 部分 | [旧库演练](../../tooling/upgrade-behavior.ts)两次只读报告一致。追加两份结构迁移后九份重跑不变，旧成员、资料、凭证、规则、Webhook、作业和事件快照未变，未回填 Bot。真实 PostgreSQL 验证 Bot 空间独占、配置与映射外键及 RLS。 |
| AC-45，AC-BOT-21、24 部分 | Web、CLI、SDK 和 REST 的计划一致。拒绝不兼容版本、身份模型与越权空间。合成身份从 4 个增加到 5 个后旧计划返回 409，CLI 退出 4，刷新后核验通过。单独验证只改角色、租约到期时间或 Webhook 开关的失效路径。冻结实例拒绝旧写入与 Runner，Worker 不启动调度。 |

证据留在每轮 `.audit/verify-koi/run-…/` 的 `run.jsonl`、`upgrade-legacy.stdout`、`upgrade-verified.png`、`upgrade-stale.png` 与 `upgrade-refreshed.png`，不提交。此处未验证 Docker 运行、正式身份切换、授权撤销、备份恢复、真实 Jira 或外部模型，不改变 M8 放行结论。

## 桌面 Runner

[D0 验证记录](runner-d0.md)与原接入专项分列。

[开发预览验证](runner-desktop-preview.md)记录 D1–D14 的部分实现、复核方法和未通过项。

2026-12-28，D12 / R3、R5，AC-DESK-35 与 AC-RUN-09、14、21 子项。开发包 `preview-b9cvft1e` 的内嵌 Agents 页以合成心跳和本机读数验证资源受限时显示负载，不出现重复授权按钮。`.audit/koi3-preview.log` 记录原生 GUI、CLI、重启和离线诊断通过。doctor、intake、offline 分别 PASS CLEAN（`run-ai1oum_l`、`run-f8hesf5n`、`run-0srsnvv1`）。未测持续系统压力。

隔离实例 `.audit/verify-koi/run-0T0LH4` 单独运行 `tooling/auto-assignment.ts` 通过。真实 Worker 和浏览器核对合成心跳的通用拒绝、额度为零、资源受限三种等待原因，恢复后原指派仅执行一次。完整 runner 专项 `run-ykX520`、`run-KGqE73` 在撤销仓库共享后服务端仍为 running，未通过。未连接外部模型或验证用户设备资源读数。

2026-12-28，D12 / Q162–Q166 / AC-DESK-35 子项。单槽 Runner 在内存警告时继续允许后台启动。`desktop-resources.test.ts` 新用例改前失败，改后资源、核心和运行时共 14 项通过。对旧包 `preview-b9cvft1e` 和新包 `preview-iy8g58dn` 的 `service.mjs` 准入函数回放内存警告、负载 95%、可用磁盘 24193 MiB、接电，后台结果由 false 变 true。严重压力仍阻止新任务，降级后分阶段恢复，负载 100% 仍阻止后台启动。未对真实设备施加内存压力。

`.audit/koi3-memory-preview.log` 记录 `Runner-efa058.456521.zip` 原生开发包验证通过，SHA-256 `f18cff0a2f97fa9e297ebfcb7a8b3d21dd33db839a77f264450238cc136932cb`。doctor、intake、offline 分别 PASS CLEAN（`run-sg3urynl`、`run-sqxqdcjb`、`run-m_ib4mlp`）。未安装或接入真实模型。
