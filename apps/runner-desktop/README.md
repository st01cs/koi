# koi Runner D0 · macOS 技术探针

仅回答 [P01–P16](../../docs/runner-desktop/architecture.md#原型验收)。不是安装程序，不接收真实任务。需要已登录桌面的 Apple Silicon Mac、Xcode 工具、Python 3、仓库 `.node-version` 指定的原生 Node、pnpm 和 Rust（实测 1.96.0）。首次编译需要 Cargo 依赖。

在仓库根目录执行：

```sh
pnpm install --frozen-lockfile
RUSTUP_TOOLCHAIN=1.96.0 pnpm runner:d0
# 手动观察，右键菜单 Quit D0 退出
RUSTUP_TOOLCHAIN=1.96.0 pnpm runner:d0 --manual
```

脚本生成 `.audit/d0/probe-*/RunnerD0.app` 和开发 ZIP，临时注册唯一的用户 launchd 作业，通过私有临时目录中的 Unix socket 发送合成进程的计数和采样。须通过脚本运行，直接打开 app 不会启动服务。结束时卸载临时作业；无登录启动项，不触碰现有 Runner 目录。自动模式会展示窗口、向本应用的菜单栏视图发送合成事件、创建并删除独立测试钥匙串。测试依赖锁定版本的 AppKit 视图类名，升级 tray-icon 时复核；不向其他应用注入输入。

手动补验：左键圆环查看面板，右键打开主窗口，打开详情；切换语言和主题，核对可读性。在窗口中选择、取消或拖入合成文件，仅记录接受状态或数量，不读内容。右键的通知和身份测试只在用户主动选择时触发系统提示；点击通知应打开详情，认证只记录布尔结果，不授予实际权限。检查对应目录的 `gui.log`。自动探针不替用户同意授权。

若驱动被强制杀死，核对本次输出目录名后，仅处理对应的 `gui/<uid>/io.koi.prototype.runnerd0.probe-<随机后缀>` 作业。勿操作已有 `io.koi.runner`。此探针无生产级身份校验、正式签名、服务注册或更新功能，禁止分发。

## 运行桌面开发预览

开发预览和 D0 使用不同入口。预览不接管已安装的 Runner。默认未配对；配对后服务会连接指定平台并可执行获准任务，仅限隔离环境。请使用上面的工具链，并在仓库根目录执行：

```sh
RUSTUP_TOOLCHAIN=1.96.0 pnpm runner:preview
node --import tsx apps/runner-desktop/client/verify.mjs
RUSTUP_TOOLCHAIN=1.96.0 pnpm runner:preview --manual
```

前两条命令均需 Chromium。第一条命令签名后生成候选 ZIP，重新解压并校验签名、内嵌前端、服务代码及版本。Chromium 用合成 IPC 检查 Agents 页不同批准状态和旧服务提示，不会代替用户批准。原生及 CLI 检查也使用解压后的 App，全部通过才输出正式 ZIP 和 SHA-256。`--manual` 仅用于交互调试，不输出正式 ZIP。脚本启动应用并操作暂停按钮，检查 GUI 退出、服务重启、普通恢复和急停，最后注销测试服务。若脚本报错，请查看 `.audit/desktop/` 下本轮的产物。第二条命令默认使用 `/Applications/Chromium.app`，也可用 `CHROMIUM` 指定可执行文件。它覆盖合成故障和临时服务 IPC，不代表原生窗口验收。

第三条命令进入交互预览。右键菜单选择“退出界面”结束此轮，脚本随后停止临时服务并移除本轮临时数据。不要录入真实凭证或使用真实工作材料。

如需单独验证本地映像，使用构建输出中的实际目录替换下方 `preview-…`。不要对同一目标重复写入。

```sh
d=.audit/desktop/preview-…
hdiutil create -format UDZO -volname 'koi Runner Development' -srcfolder "$d/Runner.app" "$d/Runner-Development.dmg"
hdiutil verify "$d/Runner-Development.dmg"
node tooling/runner-release.ts digest "$d/Runner-Development.dmg"
```

开发包不具备正式签名或公证。请不要把启动开发服务当成正式安装。将开发包复制到可写的稳定目录后，可以在同一终端使用独立测试目录启动：

```sh
export KOI_PREVIEW_HOME=$(mktemp -d /tmp/koi-preview-XXXXXXXX)
cli="$d/Runner.app/Contents/Resources/koi-runner"
"$cli" start
"$cli" open
"$cli" status
"$cli" doctor
"$cli" stop
```

`stop` 只注销当前开发目录对应的服务。退出 GUI 不会自动注销手动启动的服务。`emergency-stop` 会阻止普通 `resume`，GUI 解除需要系统身份核验。配对、工具账号、工作环境和授权请使用完整窗口。日志页可先筛选审计记录，再预览并确认导出本地 JSON。参见[集成验证范围](../../docs/verification/runner-desktop-integration.md)与[早期预览](../../docs/verification/runner-desktop-preview.md)。

合成子进程检查：`node --import tsx tooling/runner-desktop-process.ts`。独立服务短测：`python3 apps/runner-desktop/soak.py "$d/Runner.app" --seconds 12 --interval 2`，会在临时目录模拟服务崩溃，不要指向生产包。

## 运行模式、恢复及独立维护工具

仅应用运行期间模式和登录启动互斥。GUI 失联 10 秒后停止新准入，15 秒后无活跃或未知工作才自动退出；CLI 查询不续期。服务不可用时可从诊断页或包内 CLI `doctor --offline --json` 查看只读统计，不启动服务、不升级库、不解除保护。

[手动更新包获取](download.md)只产生已验摘要的 DMG，不安装。仓库工具 `node tooling/runner-installer.ts --help` 列出独立操作。`repair` 要求当前包和独立来源均可验证且构建号相同，不用于跳过签名损坏。`restore` 只接受卸载返回的备份 ID 且目标不存在。两者都要求明确版本确认、空闲、GUI 退出和服务注销，探测失败尝试撤回交换。保留用户数据和原备份，不恢复旧授权。开发预览的临时签名不能用于正式安装验证。

长测将 `soak.py` 的标准输出单独保存为 JSONL，使用 `python3 apps/runner-desktop/soak_report.py "$d/Runner.app" "$log"` 核对构建及采样。退出 0 仅表示服务观察满足要求，1 表示未达标或未结束，2 表示证据错误。见[本轮记录](../../docs/verification/runner-desktop-recovery.md)。
