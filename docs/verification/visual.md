# Thread 可视化验收记录

## 2026-12-28 桌面 Runner 工单交付回归

V3，AC-VIS-11、13、14 部分行为。桌面执行入口原先只接收摘要，未传递租约的可视化选项。`apps/runner/desktop-runtime-tools.test.ts` 用临时合成程序验证授权工单能返回结构化块，关闭生成或要求仅文字时仍只返回摘要。`apps/runner/desktop-runtime.test.ts` 用合成租约检查禁用组件和 `/submit` 请求体。两组与 Web `Content.test.tsx` 联跑通过。不是原生安装包、真实模型或完整端到端验收。旧交付只有摘要时，须更新执行端后按评审返工流程重新交付。

隔离验证 `verify.mjs run runner bot visual` 三项 PASS、CLEAN。证据 `.audit/verify-koi/run-hBNMW6/`。`runner-flow.ts` 使用桌面运行时和合成执行器，经 API 从唯一交付回读图表源码与数据集。另在 `auto-result.png` 核对合成设备交付的五根柱形。`pnpm check` 未通过，缺少测试库环境变量、执行超时及心跳序列差异，心跳用例单独复跑通过。

## 2026-12-25 合成基线

2026-12-25，本地合成验证，未整体放行。[切片](../roadmap/implementation-plan.md#可视化内容切片) · [逐项断言](../prd/visual-acceptance.md) · [分层取证](../../.agents/skills/verify-koi/features/visual.md)。

运行 `pnpm install --frozen-lockfile`、专库 `pnpm db:migrate`、`pnpm check`。Node 26.15.1、PostgreSQL 18.7。49 个测试文件、331 项通过，0 跳过。执行 `verify.mjs run visual runner bot`，三项 PASS，CLEAN 确认清理。构建 `8b2a1cb9354bb96c1a1c3002cb09beba6c86b769a48c9a39065f42b9e22bc52a`。仅合成数据，未接触真实 Jira 或外部模型。

证据在本地 `.audit/verify-koi/run-bmF3q8/`。`visual.stdout` 有 16 次修订回读和 54 次截屏。`visual-{issue,messages}-{desktop,dark,mobile}-*.png` 对应八份报告，另有双入口内联、联动和表格各一张。图集和无障碍快照均为合成数据。截图作者为人类测试身份，不是模型生成证明。

Chromium 124.0.6367.118，桌面 1480×950、移动 390×844。单轮回环服务打开 48 次，点击至 SVG 与控件就绪 7.9–84.9 ms，P95 74.6 ms；桌面选点联动 20 次，点击到两帧后断言行数 12.7–35.3 ms，P95 33.5 ms。见 `visual-timing.json`。含浏览器帧调度和驱动耗时，不等于组件渲染耗时，未排除并发测试负载。不用于证明前后性能改善。Vite 对懒加载 Chart 分块给出大于 500 kB 提示。

T1 契约及组件、T2 专库、T3 合成设备与队列、T4 浏览器。下表“部分”表示尚有实现或取证缺口，不按整项通过计。T5 缺少单独授权。操作和限制见[运行手册](../runbook.md#thread-可视化)。

| 验收 | 切片 | 状态 | 分层结果与证据 |
| --- | --- | --- | --- |
| AC-VIS-01 | V0 | 部分 | T1 五个新增直接依赖包均声明 MIT，构建通过；冷启动基线对比未完成 |
| AC-VIS-02 | V0 | 部分 | T1/T4 无 DOM 解析、残片拒绝与双主题通过，未专项量测纯文本首屏资源 |
| AC-VIS-03 | V1 | 通过 | T2/T4 双入口回读，缺数据集事务回滚 |
| AC-VIS-04 | V1 | 通过 | T2 跨空间、缺上下文和撤销项目权限拒绝 |
| AC-VIS-05 | V1 | 通过 | T1/T2 旧文本不解释、作者校验、撤回清理 |
| AC-VIS-06 | V1 | 通过 | T2 并发单胜、冲突拒绝、事务回滚和幂等 |
| AC-VIS-07 | V2 | 通过 | T4 工作项混排刷新，runner 和 bot 回归 |
| AC-VIS-08 | V2 | 通过 | T2/T4 会话混排、重复提交与卡片回归 |
| AC-VIS-09 | V2 | 部分 | T1/T4 Markdown、表格、危险链接、图片、HTML；代码高亮仅常用关键字 |
| AC-VIS-10 | V2 | 通过 | T1/T2 不支持的组件局部降级，受限章节不进入共同摘要 |
| AC-VIS-11 | V3 | 部分 | T1/T3 合成引擎验证 Skill 与禁用列表，真实引擎未验证 |
| AC-VIS-12 | V3 | 部分 | T1 CLI、MCP、SDK 测试通过；同一身份跨四端逐项比对未全跑 |
| AC-VIS-13 | V3 | 部分 | T1/T3 修正上限、纯文本偏好及坏块回退；真实修复未验证 |
| AC-VIS-14 | V3 | 通过 | T2/T3 队列身份、失效授权、重复回传与幂等 |
| AC-VIS-15 | V4 | 部分 | T1 40 个组件签名通过，T4 未逐项操作全部 32 个通用组件 |
| AC-VIS-16 | V4 | 部分 | T1/T4 已核对样例数值、单位、负数及零值；未实现六类可信来源的完整证明 |
| AC-VIS-17 | V4 | 部分 | T1 共享数据、分组和隐藏列剔除，全部转换组合未穷尽 |
| AC-VIS-18 | V4 | 通过 | T4 两入口选点、表格联动、清除还原 |
| AC-VIS-19 | V5 | 部分 | 8 个领域组件只取当前客户端已获准上下文，缺失时不可用；未逐一验证全部授权变化 |
| AC-VIS-20 | V5 | 部分 | T2 按项目分区和撤权后无附录验证通过；无法判定任意共享文本是否由受限数据推断 |
| AC-VIS-21 | V5 | 部分 | T2 撤权后详情及历史拒绝，缓存、通知等各端未做全链路撤权演练 |
| AC-VIS-22 | V5 | 部分 | T1 追问预填和禁用；未跑导航与确认唤醒完整浏览器场景 |
| AC-VIS-23 | V6 | 部分 | T4 内联已验证，复杂预览和紧凑模式缺专项截图 |
| AC-VIS-24 | V6 | 通过 | T4 侧栏、最大化、恢复及 Escape 返回焦点 |
| AC-VIS-25 | V6 | 部分 | T4 主题、键盘、移动端与 ARIA 快照；未做读屏器专项实测 |
| AC-VIS-26 | V6 | 通过 | T4 精确值回读、表格切换和内部链接重新打开；复制权限不代替读取授权 |
| AC-VIS-27 | V7 | 部分 | T2 流式累计块、不可重写及完成验证；Runner 聊天适配器仍按最终结果回传 |
| AC-VIS-28 | V7 | 部分 | T2 草稿序号、暂停恢复、过期拒写与取消；未完成真实断线接续验证 |
| AC-VIS-29 | V7 | 部分 | T2 同一作者显式关联前版及非法目标拒绝；未自动将所有 Bot 重新分析关联成版本 |
| AC-VIS-30 | V7 | 部分 | T1 版本与组件关闭时摘要降级；未建立跨多代组件映射和独立规范化树迁移 |
| AC-VIS-31 | V8 | 部分 | 共享摘要和详情接口已接入；未完成全部搜索、通知和上下文专项回读 |
| AC-VIS-32 | V8 | 部分 | T2 删除、撤回级联和取消草稿；未完成到期重试、全部投影副本清理演练 |
| AC-VIS-33 | V8 | 部分 | T1/T2 超限拒绝、64 KiB 以上按需读取；未跑 100 条混合消息性能基线 |
| AC-VIS-34 | V9 | 部分 | T4 双入口八报告截图、数据断言、计时及总览复核；未完成 Q55 全部基线 |
| AC-VIS-35 | V9 | 受阻 | T5 真实外部模型执行未单独授权，不以模拟结果替代 |
| AC-VIS-36 | V9 | 部分 | T1/T2 组件、交互、渲染、提交禁用与读回；未逐项执行重启及版本级回退演练 |

## 工单交付回归（2026-12-25）

V2、V3，AC-VIS-07、11、13、14。此前的评论截图不覆盖工单 Runner 的 `submit`。修复前，CLI 合成引擎测试在提交请求中读到 `content` 为 `undefined`。修复后，Runner 1.4.0 在获准的工单执行中安装只读技能并传回结构化内容，纯文本请求不注入。T2 使用隔离 PostgreSQL 检查无效文档拒绝、交付保存及评审后的版本回读。

T4 `verify.mjs run runner bot` 的 `auto-result.png` 显示合成 Bot 交付的五根柱形（5、8、6、11、8）及评审控件。驱动先滚动到结果卡再等待图表懒加载。T3 的 CLI 合成引擎与 T4 的合成设备分别验证，不等同于真实模型生成。旧设备只重启服务端不能获得技能，升级步骤见[运行手册](../runbook.md#thread-可视化)。

### 旧服务端与新版设备混用（AC-VIS-11、13、14）

同一合成引擎输出含 `summary` 和 `content`。旧工单租约不下发 `visual`，1.4.0 的严格解析拒绝额外字段，报 `UNSAFE_RESULT`。启用可视化后同一输出能传递给提交回调。1.4.1 对未启用通道的额外 `content` 明确报 `VISUAL_NOT_ENABLED`，不放宽解析。`engine.test.ts` 和 `device.test.ts` 覆盖分类、未知错误脱敏、失租及提交响应丢失不重放。旧版通用中断日志不能反推出模型实际输出。

2026-12-28，D3 / AC-DESK-01 品牌图标子项：Chromium 检查 Web 开发及构建版登录页图标与 favicon 同源，Runner 预览前端面板和主窗口 7 个合成场景均可解码同一 SVG。由共享图生成的 PNG 已转换并解包检查 ICNS。原生预览受 Rust `zerofrom_derive` 加载失败阻塞，未验证实际应用包。Q13 菜单栏模板不变。

2026-12-28，D3 / AC-DESK-01 原生复验：macOS 27.2.1 arm64、Rust 1.96.0，release 禁用 strip 后标准 `pnpm runner:preview` 通过。开发包 `.audit/desktop/preview-lsd11857/Runner-efa058.454548.zip`（SHA-256 `77dd4f9cd01f3efa6673ffc3b48d4796db36e8043c8dc1dc5d09b9d57353c9c6`）。解包后严格签名检查、面板和主窗口图标解码、菜单栏可见及摆尾复位通过；`koi.icns` 解出 1024 图与输入像素一致，人工检查 128 图为蓝色锦鲤，不代表所有尺寸逐像素一致。`.audit/runner-rebuild.log` 记录 GUI 暂停、服务重启、恢复、急停及离线诊断通过；`verify-koi-runner` 隔离空实例 doctor、intake、offline 分别 PASS CLEAN（`run-vzpztv7p`、`run-y22z9ju_`、`run-3erthz1o`）。未安装或发布。
