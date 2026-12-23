# 窄屏收件箱评审和紧急停止

人类在窄屏浏览器批准或拒绝 Agent 请求、回答决策、核验交付，并停止仍在运行的执行。

## Sub-features

- `mobile-approval` 批准与拒绝两项不同的授权请求。
- `mobile-decision` 回答问题并从历史重新找到它。
- `mobile-review` 逐条验证交付，检查窄屏面板宽度。
- `mobile-stop` 停止同一执行，回读执行与交付状态。

## How to get to it (user POV)

- Agent 管理 → 创建 Agent；收件箱 → 待处理 → 审批、决策、评审；历史 → 找回已答问题。
- 执行列表 → 对应执行 → 停止 → 确认原因。

## Driving it with verify-koi

Preconditions:

- `doctor` 成功。[操作脚本](../../../../tooling/ops-browser.mjs) 注册独立所有者、建立 OPS 项目和带验收项的工作；需 Chromium 可用。

- **准备。** 执行 `drive mobile`。从 `nav-agents` 填 `agent-name` 为 `Test agent`，`agent-create` 后关闭 `secret-close`；用公开接口创建两项权限请求和一个决策。
- **审批。** 在 `nav-inbox` 设置 390×844，分别点 `approve-{id}`、`reject-{id}`。待办消失，`GET /records?kind=approval` 对应状态为 `approved` 和 `declined`。
- **决策。** `answer-{id}` 输入 `Ready` 并确认。待办移除，进入 `tab-history` 应看到同一 `request-{id}`。
- **评审。** Agent 开工并提交后，`tab-pending` → `ops-refresh`，将 `[name=result0]` 选为 `passed`，检查 `.ops` 无横向溢出，点击 `approve-{submissionId}` 后待办消失。
- **停止。** 从 `nav-runs` 进入，在窄屏点击 `stop-{runId}` 内的按钮，确认 `Synthetic check`。页面出现 `[data-state=canceled]`，`GET /runs/{runId}` 为 `canceled`，`GET /records?kind=submission` 的交付仍为 `verified=true`。
- **取证。** 对照 `mobile-review.png`、`mobile-stopped.png`、`mobile-ops-browser.mjs.stdout` 中的执行 ID 和最终断言结果。

## Gotchas

- 设置页故意尝试添加未注册邮箱，对应 `/api/v1/members` 的 404 是负例。不要据此忽略其他异常。不得保存一次性凭证画面。
- 创建和导航有桌面宽度步骤，审批、评审和停止使用移动视口；不是手机真机测试，也不证明外部进程被杀死。若缺待办或验收项则失败，不要改用桌面完成关键操作。
