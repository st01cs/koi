# 导航与隐私

## Sub-features

面板打开窗口、双语和主题、键盘跳转、隐私模式及安全操作可达性。

## How to get to it (user POV)

从状态栏面板选 `Open window`，或在主窗口选择导航项。通过设置切换主题、语言；窗口可进入隐私模式。

## Driving it with Playwright

运行 [UI 驱动](../SKILL.md#drive)。面板选择 `Theme=dark`、`Language=zh`，切换到窗口后核对深色样式。中英文分别对 13 个 `nav button` 按 Enter，`h1` 与所选名称一致。Escape 返回 `Overview`；隐藏导航后 Control+, 仍可打开设置。真实服务页点 `Privacy mode`，导航按钮数量变为零，`Emergency stop` 仍可见，再点 `Exit privacy mode` 打开日志页。核对 `panel-en.png`、`overview-zh.png`、`service-settings.png` 与脚本退出码。

### 后台额度与本机批准

运行 `client/verify.mjs`。从「资源与策略」进入 Agents，检查已过期的当前指派仍可调整额度并有「重新申请」。待批准时，分别检查「待处理事项」和 Agents；在 Agents 保存合成账号额度后，工作项和后台执行应保持未选中，不能触发批准。已批准后从「授权中心」回读额度。仅批准工作项时，检查最近成功心跳的后台资格，点击「验证并补充后台授权」，确认资格更新，额度不变。使用合成 IPC，不替真实账号授权或更改额度。

### 原生状态栏鲤鱼

按 [Launch](../SKILL.md#launch) 在 Mac 跑 `pnpm runner:preview`。先检查 `AppKit status button visible with fitted icon: PASS` 和同目录 `tray-button.png` 的实际按钮绘制，不能仅凭模板帧判断显示成功。该检查不代表未被系统隐藏或遮挡。首个状态是静态图，原生 GUI 点击暂停后，检查 `Native tray: one tail flick on pause, resting frame restored: PASS`，同一目录 `koi-0.png` 至 `koi-7.png` 是从状态栏按钮图像放大 8 倍的模板帧，不是整屏录制。确认状态栏按钮没有附加文字或暂停等符号，悬停提示仍显示状态。核对仅尾鳍变化、末帧恢复、下轮未重复。系统开启减少动态效果时只应有一张静止帧和 `Reduced motion: static koi only`；不替用户更改系统设置。静音期间普通事件不摆尾，急停和故障仍提示。按轮询观察变化，不对同一批变化逐条重播。

## Gotchas

面板打开窗口检查使用合成回调；不是对原生焦点、单实例或系统辅助技术的验证。默认未确认隔离时 Agents 页应显示阻断警告，不得为通过用例关闭保护。
