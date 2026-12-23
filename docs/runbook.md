# 本地部署、迁移与恢复

## 原生配置

使用新的 PostgreSQL 18 实例和空数据库。仅限此应用使用。迁移账号需能管理角色、表、函数和访问策略。运行账号固定为 `app`，不能拥有数据库、超级用户权限或 `BYPASSRLS`。数据库和附件目录必须配套隔离。首次迁移创建 `app`，已有同名角色不会重置口令。

`cp .env.example .env && chmod 600 .env`。生成三份独立的随机值，例如分别执行 `openssl rand -hex 32`。同一个管理员占位符需使用同一值。原生开发将两条数据库 URL 的 `db:5432/project` 换成本机地址和实际数据库，`APP_URL=http://localhost:4311`。远程连接使用 TLS。若要从构建产物直接提供界面，改为 API 的实际外部地址。生产环境不要挂载含管理员 URL 的 `.env` 到 API 或 Worker。通过独立密钥管理系统分别注入运行变量。

```sh
pnpm install --frozen-lockfile
pnpm db:migrate
pnpm build
# 分别运行，或者开发时用 pnpm dev
node dist/api.js
node dist/worker.js
```

`GET /api/v1/health` 检查数据库连接；Worker 启动后应报告 `worker ready`。浏览器按 `APP_URL` 进行来源检查。反向代理需支持事件流、长连接和 `/api/v1/channel` 的 WebSocket 升级。文件默认在 `.local/files`，修改 `FILE_ROOT` 时两个进程要保持一致。可选 S3 使用 `S3_BUCKET`、`AWS_REGION`、`S3_ENDPOINT` 和独立的存储访问凭证，不要在已有文件的空间直接切换后端。

本次开发机还可用 `./tooling/local.sh` 重启已停止的本机测试库和开发服务。该脚本依赖已有的 `.local` 环境，不能代替新机器安装。

## Compose

配置独立的 `.env`，保留 `db` 主机名、`project` 库名和 `APP_URL=http://localhost:4310`，替换所有密钥占位符。执行 `docker compose config --quiet`，再执行 `docker compose up -d --build`。检查 `docker compose ps -a`，`migrate` 应以 0 退出，数据库和 API 应健康。用 `curl -fsS http://localhost:4310/api/v1/health` 检查。重启不移除数据卷。未在本机运行 Docker，以上是待检验的部署路径。外部 PostgreSQL 建议采用上面的原生进程配置；如调整 Compose，移除 `db` 及迁移对它的依赖，使用外部连接串。

## 人类与 Agent

1. 注册人类账号，新建空间和项目。在设置中通过已注册邮箱添加团队成员。新注册的 Agent 默认不具有业务权限。在设置中选择项目授权，或明确授予整个空间角色。全局资料维护权不是业务身份凭证。
2. 在 Agent 页面签发令牌。只展示一次。轮换会撤销该 Agent 在当前空间的原令牌。不要把秘密放在命令参数、工单、截图或仓库内。测试 CLI、MCP 和 Runner 的接入方法分别见 [CLI](../apps/cli/README.md)、[MCP](../apps/mcp/README.md) 和 [Runner](../apps/runner/README.md)。
3. 用个人身份创建工作项，Agent 用自己的令牌调用 `GET /work/next`、`POST /issues/:ref/claim` 和 `POST /issues/:ref/start`。这些路径省略 `/api/v1`。按返回的租约续期，读取 `/issues/:ref/context`，提交检查点、阻塞或成果。提交、独立评审和状态流转是三件事。每次新操作使用新的 `Idempotency-Key`，仅在请求丢失后用原键及原始内容重试。签发秘密的响应不会在重试时再次返回。
4. 批量修改先将 `dryRun` 设为 `true`。确认请求包含返回的 `confirmation`、相同的 ID 和变更，并将 `dryRun` 设为 `false`。删除前调用 `POST /issues/:ref/delete-preview`，再将返回的确认标识放入 DELETE 请求体。更换操作者、范围或目标版本需重新预览。确认有效期十分钟。

## Jira 导入

管理员在“导入 Jira”选择 Cloud 或 Data Center。先用 UTF-8 CSV 预演。最小示例：

```csv
Issue key,Issue id,Summary,Parent id,Comment,Comment
SRC-1,1,发布准备,,,
SRC-2,2,整理变更说明,1,初稿,校对
```

检查预览、映射、重复列和未匹配身份后确认。Worker 按批处理，可暂停、恢复和重试。确认后核对每行来源编号、目标编号、关系、附件和警告。只有 URL 的附件不算成功搬运。导入期间不发送普通唤醒或外部动作。结项后由管理员决定是否启用后续自动化，不重放历史。重导保持相同来源身份、项目和来源站点。不要清库规避冲突。

API 导入需要获授权的 HTTPS 测试站点、项目 Key、令牌，Cloud 还需邮箱。暂存凭证的密钥使用 `IMPORT_SECRET` 或认证密钥，API 和 Worker 必须一致。网络策略拒绝私网地址和重定向，内网 Data Center 不能直接使用，需另行设计受控代理或使用 CSV。当前请求体上限 32 MiB，单附件上限 20 MiB。不得使用正式客户项目做验收。

## 备份、恢复与升级

停写并暂停 Worker。保存应用版本、数据库角色配置、密钥和对象存储版本；密钥必须与数据备份分开保管。准备与数据库兼容的 `pg_dump` 和 `pg_restore`。本地文件后端执行：

```sh
node dist/backup.js backup /secure/new-snapshot
# RESTORE_DATABASE_URL 指向独立的空库，RESTORE_FILE_ROOT 指向不存在的新目录
node dist/backup.js restore /secure/new-snapshot
```

目标实例先配置原有对象所有者及非特权 `app` 角色。工具拒绝同库、非空目标库或已有文件目录，不执行覆盖恢复。文件个数相同不等于内容相同，另行核对字节、租户权限、编号、来源关系和审计。S3 后端须使用独立的对象版本快照，目前工具拒绝自动处理 S3。迁移新版本前先在克隆库运行两次 `pnpm db:migrate`；已应用的脚本内容变化会中止。验证通过后才切换连接和应用版本。回退使用保留的旧实例和文件快照，不删除新库或修改旧迁移。

## 验证

只针对隔离开发库。显式向测试进程注入 `DATABASE_URL`、`MIGRATION_TEST_DATABASE_URL`，两者都指向专用回环地址的普通运行账号。确保 `pnpm check` 未跳过数据库场景。以下步骤会创建临时身份、附件和项目；不得指向共享或生产服务。

```sh
pnpm check
# 另行启动服务后，API_URL 是后端地址，WEB_URL 是对应的页面来源
pnpm verify
pnpm exec tsx tooling/team.ts
pnpm exec tsx tooling/migration-behavior.ts
pnpm exec tsx tooling/remote.ts
pnpm exec playwright install chromium
pnpm browser
pnpm db:seed
pnpm screenshots
```

`pnpm browser` 使用构建后的 CLI、运行中的 API、Worker 和 Chromium，验证四入口接续、等待环、迭代迁移、CSV 导入以及第 501 条工作项的跨页检索与受限共享。`pnpm screenshots` 使用最近一次 `pnpm db:seed` 创建的隔离空间，还会导入 4 行合成 CSV，在浏览器排期和指派一项，再用 Agent 身份接受。复跑前用 `DEMO_FILE=.local/another-demo.json` 同时指定两条命令的凭证文件，并重新创建独立空间，避免覆盖现有演示登录信息。不要把本机凭证文件加入版本库。

`CHROMIUM` 可指定本机浏览器。独立预压脚本是 `tooling/load.ts` 和 `tooling/import-scale.ts`，均需真实 PG，执行前先确认可用磁盘、CPU 和空间隔离。它们会保留大批合成数据供核对。此次结果和限制见[验收报告](verification/README.md)。

### 验证产物

- **本机**：`pnpm screenshots` 和 `pnpm browser` 的截图脚本按进程新建 `.audit/screenshots/run-…/`，首次截图时打印目录。隔离验证使用 [verify-koi](../.agents/skills/verify-koi/SKILL.md)，取证路径为本轮 `starting.proof`（`.audit/verify-koi/run-…/`）。建议保留 7 天；确认没有待排查问题后手动清理对应运行目录，不批量删除 `.audit/`。
- **仓库**：维护[验收摘要](verification/README.md)、[产品截图](screenshots/index.html)和复现脚本。更新截图时，逐张核对合成数据和界面，确认不含凭证、个人信息或内部地址，再手动替换 `docs/screenshots/` 中的对应图片。普通测试不得改写文档。
- **CI**：[工作流](../.github/workflows/ci.yml) 成功后，仅打包指定的合成截图和构建文件 SHA-256 清单。默认分支推送保留 30 天，PR 及其他推送保留 14 天。不上传整个 `.audit/`、`.local/`、失败页面、原始日志或环境文件。
- **发布**：正式验收后，将复核过的报告、必要截图、提交 ID 和对应构建清单随 Release 或受控存储长期保存。CI 的临时产物不代替发布验收。
