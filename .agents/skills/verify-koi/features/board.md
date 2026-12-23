# 看板详情改状态与跨入口回读

人类把 ORB-8 从进行中转到评审中，刷新看板并从列表重开，Atlas 在 REST 和 CLI 看到同一版本。

## Sub-features

- `board-change` 从看板卡片打开详情并修改状态。
- `board-persist` 刷新后检查新旧列，从列表再次进入。
- `board-agent` 由另一身份核对 ID、编号、状态和版本。

## How to get to it (user POV)

- Web 登录 → 看板 → 进行中 → ORB-8 → 状态 → 评审中。
- 刷新看板 → 列表 → ORB-8；Atlas 通过 REST、CLI 查询同一编号。

## Driving it with verify-koi

Preconditions:

- `doctor` 成功，Atlas 可读 ORB-8，初始状态必须是 `In Progress`。

- **进入。** 执行 `drive board`。用 `[name=email]`、`[name=password]` 和 `auth-submit` 登录；在 `lane-In Progress` 点击 `issue-ORB-8`，确认 `issue-status` 与 Atlas 初始读取一致。
- **转换。** 在 `issue-status` 选择 `In Review`。检查 `run.jsonl` 的 `board.change`、`board.patch`：PATCH `/issues/{id}` 返回 200，ID 不变，版本恰好加一。
- **重开。** 点击 `detail-close` 并刷新，`lane-In Review` 有该卡片，旧列没有；点击 `nav-list` → `issue-ORB-8`，状态仍是 `In Review`。
- **回读。** 核对 `GET /issues/ORB-8` 与 `node dist/cli.js issue get ORB-8 --json --fields id,key,status,version`。`board.readback` 与 `board-cli.stdout` 四字段一致，CLI 退出 0。
- **取证。** 查看 `board-before`、`board-after`、`board-reopened` 三组 `.png` 和 `.aria.txt`，与日志中的前后版本对应。

## Gotchas

- 初始状态不对通常表示种子已变或已经执行过；报告失败，不先改回原状态再声称通过。
- 这里验证详情选择器，不验证拖拽、非法转换、树视图或完成条件。进入评审不等于 `Done`。
