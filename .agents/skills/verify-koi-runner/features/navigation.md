# 导航与隐私

## Sub-features

面板打开窗口、双语和主题、键盘跳转、隐私模式及安全操作可达性。

## How to get to it (user POV)

从状态栏面板选 `Open window`，或在主窗口选择导航项。通过设置切换主题、语言；窗口可进入隐私模式。

## Driving it with Playwright

运行 [UI 驱动](../SKILL.md#drive)。面板选择 `Theme=dark`、`Language=zh`，切换到窗口后核对深色样式。中英文分别对 13 个 `nav button` 按 Enter，`h1` 与所选名称一致。Escape 返回 `Overview`；隐藏导航后 Control+, 仍可打开设置。真实服务页点 `Privacy mode`，导航按钮数量变为零，`Emergency stop` 仍可见，再点 `Exit privacy mode` 打开日志页。核对 `panel-en.png`、`overview-zh.png`、`service-settings.png` 与脚本退出码。

## Gotchas

面板打开窗口检查使用合成回调；不是对原生焦点、单实例或系统辅助技术的验证。默认未确认隔离时 Agents 页应显示阻断警告，不得为通过用例关闭保护。
