---
name: verify-koi-runner
description: "验证 koi Runner 的 macOS 状态栏和桌面窗口、首次设置、本地服务、包内 koi-runner CLI、暂停与急停、诊断导出及重启恢复。修改 Runner、复现桌面问题或需要 AC-DESK 证据时使用。"
---

# verify-koi-runner

先读[功能地图](features/README.md)，按[桌面验收](../../../docs/runner-desktop/acceptance.md)选择入口。主目标是实际 macOS 开发包；浏览器补充检查 React 交互。平台配对、设备租约和业务效果另按 [verify-koi 的 Runner 专项](../verify-koi/features/runner.md)执行，不能互相代替。

## Launch

仓库根目录，已登录图形桌面的普通用户，Apple Silicon Mac、macOS 14+、Xcode 工具、Python 3、原生 Node 26.15.1、pnpm 10.22、Rust 1.96.0。首次 `pnpm install --frozen-lockfile`。只用可信本地开发构建，不用已安装实例、`.env`、真实账号、生产库或私人仓库。未另行授权不得配对真实服务、调用模型、同意系统权限、安装或发布。

```sh
set -e
v=.agents/skills/verify-koi-runner/verify.py
mkdir -p .audit/verify-koi-runner
build=$(mktemp -d .audit/verify-koi-runner/build-XXXXXXXX)
RUSTUP_TOOLCHAIN=1.96.0 pnpm runner:preview >"$build/preview.log" 2>&1
zip=$(awk '/\/Runner-[0-9a-f]+\.[0-9]+\.zip /{sub(/ [a-f0-9]+$/,"");print}' "$build/preview.log")
test -f "$zip"
app="${zip%/*}/Runner.app"
```

[预览脚本](../../../apps/runner-desktop/preview.py)自动建包、在空目录初始化 SQLite、临时注册用户服务、驱动原生 GUI 并清理。**命令退出 0** 且日志有 `GUI pause, GUI exit, persistent service restart, CLI resume: PASS` 和 `Offline doctor reads counts without restarting service: PASS` 才算完成；还须看到 `ZIP embedded assets, two version labels and synthetic approval states: PASS`。构建需 Chromium（可用 `CHROMIUM` 指定可执行文件）。仅在解压候选包并通过验收后输出正式 ZIP 和摘要；不要交付 `.partial` 或 `--manual` 产物。构建目录和桌面焦点共享，同一工作树不要并行预览。若只复验已有可信开发包，明确设置 `app` 为其绝对路径并记录包树摘要，不能声称已验证当前源码。

## Doctor

```sh
"$v" doctor "$app"
```

出现异常先跑此命令。每次启动自己的空白服务，**就绪检查只读**：校验包签名完整性、`version --json` 的开发渠道与协议 1、私有 socket 所属用户、`status --json` 中的进程号与子进程一致，初始 `mode=ready`、未暂停、无连接、任务或待回传、`accepting=false`。`doctor: READY` 后还须看到 `PASS CLEAN doctor`。这不是探测用户已安装服务；每次 drive 在自身实例重复同一检查。初始化会创建临时库，状态读取不做授权或配置变更。失败查本次最后事件、构建日志与工具版本，不连接其他 socket 兜底。

## Drive

按地图运行所需分支。包内 CLI 由脚本以非交互方式执行，非 TTY，不覆盖人工确认提示。

```sh
"$v" intake "$app"
"$v" offline "$app"
```

浏览器驱动需要 `/Applications/Chromium.app/Contents/MacOS/Chromium` 或 `CHROMIUM` 指向可信可执行文件。以下命令将固定文件名的截图隔离到独立工作目录：

```sh
set -e
root=$PWD
mkdir -p .audit/verify-koi-runner
out=$(mktemp -d "$root/.audit/verify-koi-runner/ui-XXXXXXXX")
(cd "$out" && node --import "$root/node_modules/tsx/dist/loader.mjs" "$root/apps/runner-desktop/client/verify.mjs") >"$out/ui.log"
cat "$out/ui.log"
ls "$out/.audit/desktop"
```

[Playwright 驱动](../../../apps/runner-desktop/client/verify.mjs)从当前源码构建 React，拦截页面 HTTP，使用空白 HTML、独立 Chromium 和英文 locale。`/panel`、`/window` 是合成桥接，`/service` 通过注入的 GUI 身份桥接真实临时服务和 SQLite。没有经过原生 WebView、签名对端或菜单栏；不能替代包内验收。只在现有外部边界使用合成数据，不能通过写库、调用内部 setter 或跳过拒绝步骤制造通过。

## Evidence

报告 git 提交、是否有未提交修改、构建摘要、命令、入口、实际变化与拒绝、AC 编号、未覆盖项和证据路径。`$build/preview.log` 保留原生流程和 ZIP 摘要；每次 Python 驱动打印 `.audit/verify-koi-runner/run-*/events.jsonl`，逐行记录包树 SHA-256、CLI 动作、退出码、独立状态回读和清理。检查 `tail -n 8` 并核对最后 `clean.scratchRemoved=true`，仅终态截图或 HTTP 成功不足。UI 保留 `$out/ui.log`、`$out/.audit/desktop/*.png`，下载内容由驱动在关闭浏览器前逐字或按 JSON 核对。不保存凭据、原始日志、私有数据或浏览器会话，不提交 `.audit/`。失败、环境受阻、未运行分开报告。

## Cleanup

所有命令一次性自清理。Python 复用 [soak 的服务上下文](../../../apps/runner-desktop/soak.py)，独立 HOME、KOI_PREVIEW_HOME、TMPDIR 和 Unix socket，无 TCP 端口、无 launchd 注册，可并行读同一不可变包。成功或异常均只终止并等待自己创建的子进程，再移除本次临时目录。浏览器驱动关闭本次服务与 Chromium 并移除临时根。预览脚本在 finally 中注销测试服务。若遭强杀，先核实本次创建的 PID、路径和专属作业，不能确认归属就报告受阻，不按名字杀进程、不裸跑 `koi-runner stop`、不通配清理目录。保留证据和构建产物。

## Helpers

[verify.py](verify.py) 是唯一随技能提供的可执行脚本；`"$v" --help` 查看参数。`doctor`、`intake`、`offline` 均要求第二参数是上述 `Runner.app`。任一断言失败返回非零；没有 `PASS CLEAN` 不算通过。
