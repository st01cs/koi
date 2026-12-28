# 首次启动与服务模式

## Sub-features

跳过配对、默认仅配置检查、仅应用运行期间与登录启动互斥。

## How to get to it (user POV)

空白用户目录首次打开主窗口，概览显示设置向导。不输入服务器地址或账号。

## Driving it with Playwright

运行 [UI 驱动](../SKILL.md#drive)的 `/service` 路径。连续三次 `Next`，再点 `Continue or skip pairing`。名为 `Service mode` 的组合框默认 `check`，选择 `app`，确认 `Start at login` 禁用。`Next` 后显示 `Only while the app runs`，点 `Save settings`。向导消失且独立 IPC `status.lifecycle` 回读 `step=6`、`appOnly=true`。

## Gotchas

向导未出现不能当作已完成；必须从空目录重跑。没有登录、真实工具或授权。不能据此判定真实重登、系统休眠或退出时处理活跃任务通过。

## 私有 CA 与浏览器配对（D5 / AC-DESK-10）

按技能的 UI 驱动运行 `client/verify.mjs`。「服务与空间」使用临时回环 HTTPS 服务，未导入时拒绝生成验证值，选择合成根证书后显示指纹；核对并保存后可开始配对。取消后查看、移除，恢复默认信任。确认日志含 `Private CA: refused before trust` 且 `private-ca.png` 不含配对值。`pnpm exec vitest run apps/runner/desktop-tls.test.ts` 另验签发链、错误证书拒绝、端口隔离、核对与确认、重启和 SDK 回传。合成响应和临时凭据存储不证明真实平台或系统钥匙串配对成功。

### 非标准工具位置（D6 / AC-DESK-13、14）

运行 UI 驱动的 `/service` 路径，在 `Tools and accounts` 输入临时合成 `codex` 文件绝对路径，点击 `Add`，定位对应条目后点击 `Verify version` 和 `Confirm`。核对 `Version verified.` 和 `9.8.7`，不要对用户未确认的文件执行检查。再运行 `pnpm exec vitest run apps/runner/desktop-catalog.test.ts apps/runner/tool-catalog.test.ts apps/runner/desktop-launch.test.ts`，核对改动指纹、重启、移走修复、独立 Node 与账号绑定。浏览器测试不能代替 Mac 原生文件选择器或真实模型验收。
