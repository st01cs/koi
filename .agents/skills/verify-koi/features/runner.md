# Runner 优先接入验证地图

按 [R0–R9](../../../../docs/roadmap/implementation-plan.md#runner-接入重构切片) 选择[专项验收矩阵](../../../../docs/prd/runner-acceptance.md#验收矩阵)中的操作和预期。旧 `bot`、`recovery` 只是回归基线，不证明新向导、发现或真实执行通过。

## 工单交付图表（AC-VIS-07、11、14）

运行 `verify.mjs run runner bot`。`auto-assignment.ts` 断言租约允许可视化，使用合成设备向 `/runs/:id/submit` 提交带数据集的 `content`。检查 `auto-result.png` 中 Bot 工作结果的五根柱形，再核对返工和评审。`apps/runner/cli.test.ts` 另用合成引擎验证实际 Runner 如何生成提交请求。两项均不证明真实模型生成。

## 自动路径

在仓库根目录按[启动步骤](../SKILL.md#launch)准备工具，执行下列命令，或在 `launch` 后输入 `drive runner`：

```sh
.agents/skills/verify-koi/verify.mjs run runner
```

[接入驱动](../../../../tooling/runner-flow.ts)使用隔离实例中的真实 PostgreSQL、API、Worker、Chromium、CLI 和 MCP stdio。它通过 `/api/v2/devices` 配对两个合成 Runner，模拟设备上报、配置变化和本机批准。它不访问个人设备、安装服务、扫描本机工具或调用模型。`READY.workspace` 是 Doctor 使用的旧版种子空间。接入使用另建的 v2 空间和合成 Bot Orion。

在 `starting.proof` 下核对 `run.jsonl` 的 Doctor、`PASS`、`CLEAN`，以及 `runner-runner-flow.ts.stdout` 末行的空间、Bot、Runner、Agent ID 和下表读数。所有图片文件名加前缀 `runner-`、后缀 `.png`。

| 范围（部分） | 操作与独立回读 | 图或摘要字段 |
| --- | --- | --- |
| AC-RUN-21、AC-BOT-19 | 草稿 Bot 添加仅聊天 Agent，检查 `BOT_UNAVAILABLE`、零下发、测试禁用。管理员点击 `agent-enable-bot` 后必须先等待本机批准；取消测试仍未测试，再确认后核对队列、目标 Agent 和合成 OK 回执。 | `Draft -> enabled -> locally approved -> confirmed -> passed (synthetic)` |
| AC-RUN-01、04、20 | 拒绝配对码重放、跨空间查询和无关联接入。390 × 844 下从 `mobile-bots` 进入 `bot-tab-routing`，点击 `agent-add`，唯一候选直达确认页。默认「工作项」只选当前项目，后台关闭。选择自动执行，默认不纳入已有待接单任务。切换整个空间后自动执行不可选，确认勾选应清空。改回指定项目，勾选第二个项目，未勾选 `agent-consent` 不能提交。提交后用 REST 查验未获本机批准，一项 Agent 对应两条绑定。完成页只提示 `koi-runner approve`，不含 `--project`。模拟批准后再解除。重新接入并选择当前项目自动执行，回读策略为 execute、L2，本机仍待批准。 | `mobile`、`mobile-complete` |
| AC-RUN-10、20 | 桌面从 `nav-bots` 打开同一 Bot。直接选择 `environment-pick-<id>-codex-studio`，保存草稿，刷新后从 `agent-resume-draft` 恢复。检查整个空间含未来项目，勾选后台核对每日上限，关闭后台应重置确认。改为「仅聊天」后确认。并发重复确认返回同一 Agent，CLI 只读到一个默认项。 | `select`、`profiles`、`workspace-scope`、`confirm`、`duplicateCount` |
| AC-RUN-21 | 完成页显示仍需本机批准。上报批准后重载 `agent-row-<id>`，对照六项能力与 REST。在没有项目和仓库时只有聊天就绪。 | `approval`、`capabilities`、`before` |
| AC-RUN-09、14、21 | 从待接受的指派开始，不预先用 Bot 令牌接单。网页「工作环境与仓库」改选「工作项」并勾选两个项目，核对一次授权提示。只上报当前项目的批准。取消一次、授权后修改工作项，均不能领取；重新确认后未领取仍待接受。撤去项目批准，领取失败且未接受。恢复后仅领取一次，核对 Bot 身份、非后台执行和已接受。 | `selected-scope`、`manualRun` |
| AC-RUN-02、10、14、22 | 拒绝跨空间和不可见项目。CLI 用 `--project-scope` 改为全空间，旧绑定批准无效。新建第三个项目，心跳扩展为 3 项。移除 Bot 的项目访问后，在下一次上报前预览路由就应拒绝。撤销项目后，即使继续上报旧批准也只保留聊天。 | `scopedProjects`：`selected: 2`、`expanded: 3`、`revoked: 0` |
| AC-RUN-02、22、23 | MCP 不能自批。`bot_agent_add` 产生申请，拒绝追加未申请的项目权限。只批准设备后，非交互 CLI 重试仍待账号授权。补齐后 MCP 明确重试才新增 Agent，不改默认项。 | `grants` |
| AC-RUN-06、16、21、22 | Web 暂停 Agent，CLI 回读和恢复，MCP 回读并切换默认项。桌面和移动端进入空间设置 `tab-runners`，展开 `runner-row-<id>`，请求重扫并检查设备确认。核对平台暂停、本机暂停和关联暂停的作用域。配置指纹变化后拒绝旧确认，恢复后在设备详情查看分项授权，用 CLI 仅撤销账号，确认设备不再收到此 Agent，再解除。旧 Agent 不能恢复或接单。 | `settings`、`grants`（截图）、`mobile-settings`、`paused`、`localPause`、`linkPaused`、`rejected`、`restored`、`detached` |

**排错**：`FAIL` 中的 `Runner` 阶段名与行号指向本轮失败点。`LOCAL_APPROVAL_REQUIRED` 是接入后尚未上报本机批准的预期状态，不代表模型已测试。若审批后仍未就绪，核对本轮设备上报与申请范围，不要改库或打开真实引擎。`PASS` 只证明上述自动路径，真实多设备和四种引擎的 AC-RUN-24 仍需单独授权与取证。

## 自动接单与执行

`drive runner` 接着运行[指派探针](../../../../tooling/auto-assignment.ts)。使用另一合成空间、真实 Worker 和浏览器、合成设备上报与交付，不访问个人账号。覆盖 B4、B7、R3、R5 的 AC-07、26、AC-BOT-11–13、AC-RUN-09、14、21 子项。按下列顺序核对同一轮 `runner-auto-assignment.ts.stdout` 及五张 `auto-` 图片，再核对下节七张 `review-` 图片。

1. 新指派的唤醒进入 `ready` 后仍待接受，默认 `notify`，`notifyRuns=0`。打开 `bot-tab-activity`，选 `assignment-mode-accept`，L1 不勾选已有工作项，保存。新指派自动变为 `accepted`，`acceptOnlyRuns=0`。旧指派不变，另一个项目仍为仅通知。
2. 撤下设备的后台批准和平台 Agent 后台权限。在 `assignment-level` 选 L2，选 `assignment-mode-execute`，核对已有指派默认未勾选。勾选 `assignment-include-pending` 并用 `assignment-save` 保存。`auto-policy.png` 记录保存前的选择，保存后用 REST 回读项目和策略。打开旧指派，核对 `BACKGROUND_PLATFORM_DISABLED` 和零次执行。由同时拥有 Runner 的管理员展开 Agent，先取消再确认 `agent-enable-background`，核对原 Agent、平台每日上限、项目策略和本机仍未批准。此时 `assignment-status` 与 API 均应显示 `BACKGROUND_DENIED`，见 `auto-waiting.png`。再通过同一 Agent 的两次心跳依次上报 `BACKGROUND_QUOTA_ZERO` 和 `BACKGROUND_RESOURCE_BLOCKED`。每次核对 API 状态为 `waiting`，原因与 `assignment-status` 的 `data-reason` 一致，页面依次提示本机后台额度为零、本机资源策略暂停后台执行。三次均无执行。
3. 恢复后台批准，不改派、不手动接单或派发。Thread 先显示等待领取。两次并发领取只能取到一个任务，之前为 `pending`，之后为 `accepted`。核对 Bot、Agent、绑定、唤醒关联的 Run ID 和 `background=true`。领取前 WEB-1 在「待处理」，领取后在「进行中」（`auto-progress.png`）。任务载荷、详情和 REST 状态须一致。
4. 正式提交后、结束执行前，REST 应返回 `In Review`，工作说明修订号不变。执行结束不再增加工作项版本。`auto-result.png` 显示一份待评审结果，不再有等待提示。刷新看板，`auto-review.png` 中 WEB-1 在「评审中」，仅接单的 WEB-2 仍在「待处理」。检查 `workflow` 依次为 `To Do`、`In Progress`、`In Review`、`In Review`。再次领取为空，`runs=1`、`submissions=1`、`manualPosts` 两项均为 0。
5. 另在专用测试库运行 `apps/api/bots/activity/assignment/assignment.test.ts`、`apps/api/bots/routing/automatic.test.ts` 和 [workflow.test.ts](../../../../apps/api/bots/routing/workflow.test.ts)，核对暂停与恢复、限额、撤权、改派、导入静默、撤回与重复调度。确认未提交不送审、重复交付不重复转换、保留后续阶段、自定义流程和角色限制生效。要验证真实独立进程的心跳和领取，另跑下方[安装包探针](#独立-runner-探针)。

## Thread 评审与返工

M5.2、B4、B7，AC-07、AC-26、AC-27、AC-BOT-11–12 子项。`drive runner` 在同一个 WEB-1 上继续。以下 v1、v2 是交付版本，不是 API 版本。不要对日常工作项执行。

1. 打开「讨论与附件」中的 `thread-result-<提交 ID>`。`review-changes-<提交 ID>` 在意见为空时禁用。第一项选未通过，在 `review-comment-<提交 ID>` 填具体修改要求，核对 `review-request.png`。点击请求修改后读回 v1 的评审人和意见，旧版再批准返回 `STALE_SUBMISSION`。看板回到进行中，负责人、已接单状态和工作说明修订号不变。
2. 设备缺少 `supportsRework` 时，`review-waiting.png` 应提示 `REWORK_UNSUPPORTED`，领取为空。恢复能力后，`review-rework.png` 显示返工等待领取。两次并发领取只能得到一份新租约。检查任务、原 Bot、后台执行标志和 `job.rework` 的评审 ID、意见、上一版摘要、成果引用、证据与限制。
3. 新执行正式提交 v2 后刷新，工作项回到评审中，新版 `previousId` 指向 v1，验收项不能沿用旧结论。未核实就点 `review-complete-<提交 ID>`，核对 `review-blocked.png`、HTTP 409、评审仍只有一条、v2 仍为 `open`。
4. 在 390 × 844 下核对 `review-mobile.png`。逐项填写验证结果、证据和意见，点击「评审通过并完成」。刷新后 `review-history.png` 要同时显示 v1 需修改、v2 已批准、各自意见和证据；`review-done.png` 中只有 WEB-1 进入已完成。REST 读回 `rework.workflow` 依次为 `In Progress`、`In Review`、`Done`，累计 `runs`、`submissions`、`reviews` 均为 2，`context=1`、`verified=true`。顶层计数只记录首轮，全程不手动接单或派发。
5. 用上节 PostgreSQL 用例补测自评、指定评审人、旧版、活跃运行、阻塞回滚和仅批准。撤权、关闭策略、手动领取、新提交和静默导入不得导致重复返工。Runner 降级不应阻塞同一绑定的其他任务。`drive bot` 不能替代这组检查。

## 交互配对与 Codex 真实测试

AC-RUN-03、04、06、07、08、21 子项。使用同轮隔离实例和从安装包解出的 Runner。只用专用测试目录、合成登录和回环模拟端点。不要让个人账号、真实模型或计费请求参与回归测试。

1. 在真实终端执行 `connect`，不传前后台选项。保持服务选择提示未回答，在 Web 接入 Agent。超过两分钟后重新加载诊断页，确认在线且 `lastSeen` 推进。另一个终端的 `status` 应为 `running: true`，`agents` 应为 `state: assigned`。按 Agent ID 核对 `agents[].approved` 从 `false` 到本机批准后的 `true`。不能只查 `inventory.profiles` 或汇总值。此时模型请求数应为零。
2. 在 macOS 上准备专用的原生 Codex 可执行文件。从仓库根执行 `node --import tsx tooling/codex-sandbox.ts /绝对路径/codex`。此[沙箱探针](../../../../tooling/codex-sandbox.ts)使用临时 HOME，只允许访问本次回环端口。必须看到一次请求和 `OK`。不能用 `trusted-host`、版本探测或模拟 CLI 代替此项。
3. 在隔离网络下，使用真实 Codex 和本地模拟 Responses 端点，在 **Agent → 诊断 → 真实测试** 点一次测试执行。核对仅一次请求，提示只要求 `OK`，不含项目、Bot Home 或普通任务的 JSON 指令。分别验证 `OK`、`{"summary":"OK"}` 通过，`OK` 后附带其他内容失败，前台输出 `UNSAFE_RESULT` 而无回复正文。记录测试前后截图。真实服务另需授权，不能以回环端点通过代签。

## macOS HTTPS 与超时上报

AC-RUN-08、21 子项。回环 HTTP 通过不能证明系统 HTTPS 信任链可用。使用一次性 HOME、安装包解出的 Runner、合成凭据和同一版本的原生 Codex。不要给系统安装根证书或关闭 TLS 校验。

1. 在安装了命令行开发工具的 Mac 上运行 `pnpm exec vitest run apps/runner/engine.test.ts apps/runner/cli.test.ts`。核对沙箱中两个 TLS 服务可用、工作区外文件仍不可读、剩余时间不足不发起推理，以及 503 后仅重试原结果。
2. 用系统信任的测试证书单独核对 HTTPS 握手，不传个人账号、提示或业务数据。确认无效证书仍被拒绝。对 `waiting for network`，只核对前台 `MODEL_NETWORK` 与模拟端点零请求。无法提供系统信任的证书时，记为该项未验，不用明文 HTTP 替代。
3. 回环模拟服务接受请求但不结束响应流。在隔离代理中只让前三次 `chatResult` 上报返回 503。确认测试在 60 秒执行上限后停止，上报重试不重复调用引擎，网页最终显示失败而不是已过期。恢复模拟服务，手动再次确认后应通过。断网超过任务时限时仍可过期，不得补交过期成功结果。

## Codex 被标为 unsupported

AC-RUN-05、06、07、21 回归。先执行 `pnpm exec vitest run apps/runner/discovery.test.ts apps/runner/engine.test.ts apps/runner/cli.test.ts apps/web/src/runners/onboarding.test.tsx`。独立复验时只用隔离实例、临时 HOME、私有的 `KOI_RUNNER_HOME` 和合成登录文件。不要读取个人凭据或发起推理。

1. 固定 Codex 版本和同一设备配对。分别用空配置、顶层 `model_provider = "openai"` 和只在 `[profiles.work]` 设置其他提供商的配置重扫。无登录时三者都应为 `login`。使用通过本机登录状态检查的合成凭据时，应能选择 Codex，仍需勾选授权。
2. 参考[自定义提供商示例](../../../../apps/runner/README.md#codex-appears-as-unsupported)，加入合成请求头、`query_params` 和未知字段。在同一份配置、合成登录和配对下对照 1.1.3 `connect` 与 1.1.4 `run`。`PROVIDER_OPTIONS` 应变成 `ready`。确认 `profile-pick-codex-default` 可点击，接入后仍需本机授权。Web、REST 和缓存不含地址或凭据。用独立 `env_key` 重试，缺少指定变量只能为 `login`，不得回退到其他账号。
3. 检查临时配置只包含指定服务，不继承其他提供商、MCP 和工具权限。合成认证命令在扫描和授权时均不执行。交互授权应展示目标来源及命令提醒，不展示路径和参数；非交互授权缺少 `--allow-provider-command` 时拒绝。更换地址、请求头引用值或命令后旧指纹失效。若用真实 CLI 验证请求，只允许合成凭据、本机回环模拟服务和阻断其他出站流量的沙箱。核对路径、查询参数、请求头与认证匹配的布尔值，不记录请求头或正文。
4. 切换到缺少定义的自定义提供商、无效 TOML、过宽的合成登录文件权限，分别验证 `CUSTOM_PROVIDER`、`CONFIG_INVALID`、`AUTH_ACCESS`。核对 `koi-runner scan` 和前台 `Local check`，设备上报不得含本机原因、配置值或路径。网页应提示本机检查而非更新 Codex，且不可选择。修复后复用配对重扫。

## 独立 Runner 探针

覆盖 AC-RUN-02–05、08–10、13–15、17、22 的本机子集。另开 `verify.mjs launch`，等待 `READY` 并输入 `doctor`。在第二个终端从仓库根执行，替换为**同轮**的 `starting.cwd` 和 `READY.url`。仅用于验收脚本新建的回环实例，不能使用日常开发服务。需要 Node 26、Git 和可用的原生隔离。macOS 还需本机构建工具。不要在常用账户中运行外部引擎。

```sh
set -e
OUT="$PWD/.audit/verify-koi/package-$(date +%s)"
mkdir -p "$OUT"
cd '<starting.cwd>'
node --import tsx tooling/package-runner.ts "$OUT"
(cd "$OUT" && shasum -a 256 -c *.sha256)
BIN="$OUT/koi-runner"
if [ "$(uname -s)" = Darwin ]; then
  pkgutil --expand-full "$OUT"/*.pkg "$OUT/unpacked"
  BIN="$OUT/unpacked/Payload/koi-runner"
fi
API_URL='<READY.url>' KOI_ISOLATED_RUNNER_TEST=1 node --import tsx tooling/packaged-onboarding.ts "$BIN" >"$OUT/probe.log" 2>&1
cat "$OUT/probe.log"
```

[探针](../../../../tooling/packaged-onboarding.ts)创建私有临时 HOME、四个合成可执行程序、带未提交修改的 Git 仓库和独立 Bot。要求看到实际独立进程配对、四次本机批准、Bot Home 与单 Agent 指令隔离、四个模拟子进程响应、非项目对话、后台及显式单次执行、工作树保护、续期与撤销。核对 Codex 与 Claude 各一次交互批准，不输入项目 UUID。新建项目仅全空间临时目录获得授权，工作树不扩大。另对新项目启用 L2 自动执行，只创建指派，不调用接单或派发，检查 `automatic assignment to packaged Runner passed`，确认后台运行成功、由正确的 Bot 和 Agent 执行，工作项已进入 `In Review`。请求修改后必须看到 `rework via packaged Runner passed`，合成子进程从实际输入核对原任务、评审意见、上一版摘要及引用，重提 v2 后批准完成。变更范围后，旧工作与后台授权失效，账号仍可聊天。检查日志末尾 `release=false` 和退出码，失败时保留脱敏错误，不把 `--version` 当成执行证明。结束后回原 PTY 输入 `cleanup`，核对 `CLEAN`。这条路径不安装用户服务、不连接真实账号，也不替代 AC-RUN-24。

## 隔离与判定

1. 按[技能启动及诊断](../SKILL.md#launch)准备本轮隔离实例。检查候选构建、动态地址、当前身份与公开契约。如果仍是手填模型连接 → Agent → 设备 → 绑定的旧路径，记下未实现的目标，不能用旧路径替代。
2. 在空白测试空间建立合成 Bot、独立设备目录和专用测试仓库。以另一空间同名资源验证隔离。设备注册、安装服务、账号登录、执行引擎、卸载或清理只在明确获准的测试环境进行。不要读取个人凭证、改已有配对、清库或使用个人仓库做破坏性测试。
3. 先跑无推理路径，再单独取证已授权的实际调用。对每项核对发起身份、业务目标、另一入口的持久状态和平台审计。设备动作另查设备结果；断连无法确认时记录未知。失败后从正常修复入口重试，检查无重复授权、Agent 或业务效果。

## 按切片取证

| 范围 | 最少观察与证据 |
| --- | --- |
| R0 · AC-RUN-01–02 | 同配置并发提交、跨空间拒绝、两名所有者分别审批。保存契约与独立查询，确认只有一个 Agent，关联本身不授予执行权。 |
| R1–R2 · AC-RUN-03–06 | 录下空列表 → 已连接设备 → 发现结果 → 断网缓存 → 恢复重扫。跳过配对码与登录画面。比对实际服务、探测范围与模型调用计数。 |
| R3–R4 · AC-RUN-07–12 | 比较授权前后、额度耗尽、默认项切换、两设备和两 Bot 的结果。保存脱敏路由解释，核对改换设备后 Bot 不变、Agent 和 Run 不同。 |
| R5 · AC-RUN-13–15 | 保留无项目聊天、工作区选择、Home 同步和写入拒绝画面。比较专用仓库变更前后和未交接文件，不能只看成功提示。 |
| R6 · AC-RUN-16–19 | 录下暂停、等待解除与取消、离线撤权、换机或重配。平台与设备时间线分列，核对原文件、凭证失效和重复执行防护。 |
| R7 · AC-RUN-20–21 | 桌面及窄屏分别记录唯一候选直达确认、多账号选择、草稿恢复、按场景就绪状态、Runner 详情及受限视图。权限拒绝后从另一入口复查无副作用。 |
| R8 · AC-RUN-22–23 | CLI 交互和非交互、MCP、REST、Web 交叉回读同一对象。保留待授权及拒绝自批的结构化结果，再核对获准操作。 |
| R9 · AC-RUN-24 | 在相同候选版本逐项复验 01–23，逐引擎列明平台、版本、真实调用及取消结果，核对故障恢复、未决外部结果和设备接续。 |

## Gotchas

`auto-assignment.ts` 直接提交合成内容，不能发现桌面 Runner 丢弃 `content`。工单图表回归另跑 `pnpm exec vitest run apps/runner/desktop-runtime{,-tools}.test.ts`，分别检查执行器输出与提交请求。若浏览器驱动超时，检查本轮最后一个命令和 `CLEAN`，不要沿用前一轮截图。

## 归档

界面操作保留截图或录屏，配套前后状态和拒绝证据，按 [Evidence](../SKILL.md#evidence) 与[验证产物规则](../../../../docs/runbook.md#验证产物)放入本轮 `.audit/` 目录，不提交原始证据。配对命令、账号、秘密、私人路径和会话不得出现在产物中。按编号分列自动化、模拟与真实验证，标记通过、失败、受阻或未运行；手工证据不能由旧驱动的 `PASS` 代签。仅清理本轮创建的隔离资源。
