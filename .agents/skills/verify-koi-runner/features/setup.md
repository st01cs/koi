# 首次启动与服务模式

## Sub-features

跳过配对、默认仅配置检查、仅应用运行期间与登录启动互斥。

## How to get to it (user POV)

空白用户目录首次打开主窗口，概览显示设置向导。不输入服务器地址或账号。

## Driving it with Playwright

运行 [UI 驱动](../SKILL.md#drive)的 `/service` 路径。连续三次 `Next`，再点 `Continue or skip pairing`。名为 `Service mode` 的组合框默认 `check`，选择 `app`，确认 `Start at login` 禁用。`Next` 后显示 `Only while the app runs`，点 `Save settings`。向导消失且独立 IPC `status.lifecycle` 回读 `step=6`、`appOnly=true`。

## Gotchas

向导未出现不能当作已完成；必须从空目录重跑。没有登录、真实工具或授权。不能据此判定真实重登、系统休眠或退出时处理活跃任务通过。
