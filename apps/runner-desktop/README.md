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
