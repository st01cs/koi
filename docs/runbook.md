# 本地部署、迁移与恢复

以下命令针对现有实现。Web 新空间可试用 [Bot 模型](#bot-工作空间)。旧空间默认不切换，可在隔离副本做[升级预检](#bot-升级预检)和[改写演练](#隔离副本演练)。[正式切换、回退与恢复设计](bot-migration.md#升级操作与恢复)仍是目标，不能用于现有实例。

## Runner 范围授权升级

升级已有实例前备份数据库，停止旧 API 和 Worker。按下方原生配置使用原实例的迁移账号运行 `pnpm db:migrate`（包括 `apps/api/bots/routing/scope/schema.sql`），重新构建并启动 API、Web 和 Worker。不要清库。设备端停止旧进程，按 [Runner 安装包说明](../apps/runner/README.md#build-a-local-package)更新到 1.3.0，保留原用户和状态目录，启动 `koi-runner run` 或原用户服务。有效配对无需重做。

旧授权只保留原项目绑定，不自动升级为整个空间。需要后台执行或替换范围时，在设备端执行一次 `koi-runner approve` 并核对范围。旧版 Runner 不上报本机后台许可，新服务不会据此允许自动接入的 Agent 后台运行。

## Bot 自动接单与执行

升级前备份数据库，停止旧 API 和 Worker。使用原实例迁移账号运行 `pnpm db:migrate`，确认包含 `apps/api/bots/activity/assignment/schema.sql` 和 `apps/api/bots/activity/rework/schema.sql`。重新构建、启动 API、Web 和 Worker。无需清库。新项目和已有项目均默认仅通知，原有自治上限不变。

1. 在目标项目进入 **Bot 中心 → 普通 Bot → 自主活动**。人类管理员核对项目名，选择「仅通知」「自动接单」（至少 L1）或「自动接单并执行」（至少 L2），保存项目策略。仅调高自治上限不会启用自动执行。每日建单上限不是执行额度。
2. 默认从新指派开始。要处理此前仍待接受的指派，保存时勾选「本次也处理已有待接单的工作项」。范围是本项目中该 Bot 所有仍有有效指派唤醒的待接单项，不是单个工单。自动执行可能产生费用。只希望执行一项时使用 Agent 页的单次授权。
3. 自动执行需要在线 Runner、有效的 Agent 项目范围、平台与本机均批准后台执行、可用额度和空闲槽位。检查 [Runner 范围授权](#runner-范围授权升级) 和工作项「讨论与附件」。`GET /api/v2/issues/:ref/assignment-status` 返回 `idle`、`waiting` 或 `queued`。普通指派唤醒默认有 10 秒合并窗口；已就绪的自动请求暂时受阻时 Worker 会复查，无需重复指派。排队仍是待接受，领取成功才接受并开工。
4. 改回「仅通知」会撤销尚未领取的自动派发，不会停止已经开始的运行或撤销单次手动授权。关闭、改派、撤权失效的唤醒和 Jira 导入历史不重放。排障参见[验证地图](../.agents/skills/verify-koi/features/runner.md#自动接单与执行)。

**看板状态**：默认流程下，仅接单或排队仍是「待处理」。Runner 自动领取后进入「进行中」，Bot 正式提交后进入「评审中」。若只看到执行成功，先到「讨论与附件」检查是否有当前工作说明对应的待评审结果，再检查项目和类型是否允许该 Bot [转换状态](delivery-and-review.md#交付提交q47)。

已有交付不会因升级重跑或批量改状态。确认最新提交仍待评审、工作说明没有改变且无人已推进到其他阶段后，由有权限的成员打开工作项，在「状态」中选择「评审中」。不需要重新指派或重新执行。

## 评审与返工

先升级服务端，再更新 Runner。打开工作项的「讨论与附件」，在最新 **Bot 工作结果** 卡片上查看成果与限制，核对验收标准和证据。指定评审人的交付只能由该人处理。普通回复不会触发返工。

- **请求修改**：写明哪里不符合要求、希望如何修改。默认流程回到「进行中」，保留原 Bot 和已接单状态。请求时项目已启用「自动接单并执行」且授权有效，Worker 才会安排返工。仅通知或仅接单需手动派发，之后开启自动执行不会补跑。自定义流程不允许退回时保留意见，不自动派发。
- **仅批准**：批准当前交付，不关闭工作项。解决剩余阻塞、核实标准后，按工作流手动完成。
- **评审通过并完成**：逐项验证后点击。未满足条件时本次评审和状态变更一并回滚，先解决提示的问题再重试。

出现 `REWORK_UNSUPPORTED` 时，按[升级步骤](#runner-范围授权升级)更新到 `koi-runner` 1.3.0 或更高版本。保留配对，确认新进程已上报能力。有效自动请求会重试，无需重新指派。新版本交付会再次送审，可在同一 Thread 比对[历次意见与证据](delivery-and-review.md#评审策略q48)。

## 原生配置

使用新的 PostgreSQL 18 实例和空数据库。仅限此应用使用。迁移账号需能管理角色、表、函数和访问策略，并能安装 `btree_gist` 扩展。运行账号固定为 `app`，不能拥有数据库、超级用户权限或 `BYPASSRLS`。数据库和附件目录必须配套隔离。首次迁移创建 `app`，已有同名角色不会重置口令。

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

## Wi-Fi 测试 HTTPS（macOS）

仅限可信测试网络、专用本机数据库。先完成上面的原生配置、迁移和构建，安装 Caddy（`brew install caddy`），停止原来的 API、Worker 和开发服务器。不需要 `brew services start caddy`，也不要使用 `sudo`。从仓库根执行：

```sh
pnpm lan:setup   # 检测 Wi-Fi IPv4、验证 Caddy 配置、初始化本地 CA 并导出公钥证书
pnpm lan:start   # 前台运行。每次启动重新检测网卡、复用 CA，按需为当前 IP 签发证书
# 另开一个终端
pnpm lan:status  # 显示 URL 和 CA 指纹，以实际 HTTPS 来源验证 API、数据库和 Worker 状态
pnpm lan:cert    # 重新导出 .local/lan/koi-test-ca.crt，不含私钥
pnpm lan:stop    # 停止这一实例的代理、API 和 Worker，不停止 PostgreSQL
```

`lan:start` 使用已有 `dist` 和 `apps/web/dist`，不改 `.env`、不迁移或重置数据。仅对本机 `local.sh` 已有的 55432 集群尝试恢复运行。外部访问使用命令显示的 `https://<Wi-Fi IPv4>:8443`，Caddy 只绑定这个 IP，转发到 `127.0.0.1:4310`，API 和 Worker 统一使用该 HTTPS `APP_URL`。Wi-Fi 断开时不回退到所有接口。IP 变化后执行 `lan:stop`、`lan:start`，用新地址重新登录；Runner 绑定了原始地址，换地址前应核对并安排重新配对与授权。建议在路由器上保留租约。

更新正在提供服务的 Web 时，在同一个工作目录执行 `pnpm build`，不要先清空 `apps/web/dist`。默认构建先写临时目录，再发布资源，最后原子替换 `index.html`。保留最近三组不同的带哈希资源，包括当前版本。全新容器或全新目录不含之前的资源。旧标签页如遇加载失败，点击**刷新页面**。如果已经提交过表单，先在列表中核对工作项，不要重复提交。

在可信渠道分发 `.local/lan/koi-test-ca.crt`，用 `openssl x509 -in koi-test-ca.crt -noout -fingerprint -sha256` 与服务器的 `lan:cert` 输出核对。不要分发 `~/.koi-test-https` 中的任何私钥。工具不修改系统信任；仅在测试客户端为浏览器信任该 CA（macOS 可在“钥匙串访问”中导入登录钥匙串并为 SSL 设置信任），测试结束移除。信任根证书会影响其他站点，勿在不受控设备上导入。只运行 Runner 时使用[专用 CA 参数](../apps/runner/README.md#private-https-for-lan-tests)，不需要改系统信任。不要跳过 TLS 校验。

**工作项等待 `BACKGROUND_DENIED`（R3、R5 / AC-RUN-09、14、21）**：先在 Bot 自主活动中核对该项目的 L2 自动接单并执行策略，再看 Agent 的项目范围与后台开关。工作项获批和真实测试通过不代表后台可用。设备所有者打开 Runner 桌面端「Agents」，核对工作项、后台权限和本机账号今日用量。缺少权限时撤销原批准，重新申请并明确选择需要的权限。本机每日后台额度默认 0，不继承平台上限。在「调整本机后台额度」核对共享账号和费用风险后验证保存。若受资源限制，检查运行时段、供电和专注状态。等待 Runner 心跳和 Worker 重试，先核对执行记录，避免重复手动派发。

**Runner 非标准安装目录（D6 / AC-DESK-13、14）**：打开「工具与账号」，选择工具文件（入口名 `codex`、`claude`、`gemini`、`opencode`）或包含它的目录，也可填绝对路径，点击「添加」。不会递归搜索。Node 脚本可在「设置 Node」中选择可信的 `node` 文件，留空恢复自动查找。仅对可信程序确认「验证版本」：禁网、临时 HOME、仅运行 `--version`，不验证登录、额度或模型可达性。文件可用不等于已获准执行。多个实例可设默认，空间专用账号可单独指定。升级、移动或指纹变化后，核对文件与关联 Agent，选择「修复」确认原路径或填写新路径，重新发现账号并复核审批。移除不会删除磁盘上的工具。真实测试失败原因需要 API 和 Web 同步升级，按运行手册先执行 `pnpm db:migrate`。

**Runner 桌面端（D5 / AC-DESK-10）**：打开「服务与空间 → 浏览器配对」，先填写 HTTPS 服务地址，再展开「私有 CA 证书（可选）」。选择服务管理员提供的单个 PEM 根证书（不超过 16 KiB），核对目标主机、端口、SHA-256 指纹和有效期，再验证并保存。不要导入站点证书、中间证书、私钥或证书包。验证通过后重新开始配对，使用新验证值和对应引用。私有根只替换该 HTTPS 主机和端口下所有空间的默认信任；不写入系统钥匙串。连接、续期、心跳、领取与回传共用此设置。服务地址改变时重新配置；更换根证书时重新核对并保存，验证失败保留旧配置。选择「查看当前配置 → 移除此服务的私有 CA」恢复默认证书验证，原有连接的后续请求可能失败。

```sh
# 替换为 lan:status 输出的实际地址
curl --noproxy '*' --cacert .local/lan/koi-test-ca.crt 'https://<Wi-Fi-IP>:8443/api/v1/health'
```

## Compose

配置独立的 `.env`，保留 `db` 主机名、`project` 库名和 `APP_URL=http://localhost:4310`，替换所有密钥占位符。执行 `docker compose config --quiet`，再执行 `docker compose up -d --build`。检查 `docker compose ps -a`，`migrate` 应以 0 退出，数据库和 API 应健康。用 `curl -fsS http://localhost:4310/api/v1/health` 检查。重启不移除数据卷。未在本机运行 Docker，以上是待检验的部署路径。外部 PostgreSQL 建议采用上面的原生进程配置；如调整 Compose，移除 `db` 及迁移对它的依赖，使用外部连接串。

## Bot 工作空间

1. 登录后新建空间和项目。Web 使用 `POST /api/v2/workspaces`，`/me` 的 `workspace.botModel` 标记空间类型。旧种子和旧 API 创建的空间仍是 v1。`GET /api/v2/capabilities` 返回 `live` 和服务能力，不代表已有空间都切换了。普通运行下 `legacyWrites: true` 也不允许在 Bot 空间执行 v1 业务写入。
2. 人类管理员打开 **Bot 中心 → 新建 Bot**，选择模板、名称与用户名。核对维护者，启用草稿。在项目看板新建工作项并选中 Bot。指派、接受、申请开工是三个不同动作。没有配置仍能接单，开工返回 `NO_CONFIGURATION`。添加 Agent 要进入该 Bot 的**执行接入**，不能用旧 Agent 注册接口。技术主体没有成员身份，自动化 Bot 不能被指派。
3. 在文件页查看 `SOUL.md`、`AGENTS.md` 和 `Memory.md`。可另建 `CLAUDE.md`。指令修改要审批，版本冲突时先核对差异。记忆候选通过记忆面板确认，不通过上传 `Memory.md` 注入。切换客户端时重新拉取，不合并不同主体的工作副本。
4. 在消息页进入会话，正式转单需另行确认。在「我的工作」和收件箱核对待处理的权威记录。审批前核对请求人、项目、工具、目标、风险、有效期和版本；重复处理时重新读取，不盲目重放。
5. 选中项目后进入 **空间设置 → 自动化**。核对 `@automation`、项目键和有效暂停状态。管理员可创建、编辑、禁用、启用或归档规则。临时停用请勿选归档。撤销动作权限时填写理由；出现 `AUTOMATION_ACTION_DENIED` 时先核对项目权限、规则版本和作用范围，再恢复许可并重试失败项。空间和项目均已恢复才会继续处理，可能包含暂停期间的事件。详见[托管规则](automation.md#平台托管-bot-的统一规则)。

v2 CLI 用 `automation settings --input '{"projectId":"<项目 UUID>"}'` 读取当前权限版本。`automation permissions` 提交 `projectId`、`version`、完整的 `allowed` 数组和 `reason`；空数组拒绝全部动作。版本冲突时重新读取并核对差异。`automation list/create/revise/update/archive` 分别列出、创建、编辑、启停和归档规则；`automation history/retry` 查历史或重试，`automation status/control` 查暂停或更改状态。扩展 MCP 使用对应的下划线名称，如 `automation_settings`。

[CLI](../apps/cli/README.md) 和 [MCP](../apps/mcp/README.md) 使用受保护环境中的 `API_URL`、`WORKSPACE_ID`、`API_TOKEN`。`KOI_API_VERSION=v2` 或 `--v2` 选择 v2。MCP 默认只发现核心工具，`--extended` 增加管理工具，不签发 Bot 凭证。使用 `bot token` 或 `POST /api/v2/bots/:id/token` 必须是人类管理员；轮换会撤销该 Bot 之前的凭证。避免在运行中轮换，不记录签发输出。下例使用人类管理员凭证和已选 Bot 的 ID：

```sh
export KOI_API_VERSION=v2
node dist/cli.js bot list --json
node dist/cli.js pending --json
# HOME_COPY 为专用的空目录，权限 0700。同步的文件权限为 0600。
node dist/cli.js home pull "$BOT_ID" --dir "$HOME_COPY" --json
# 本地编辑已跟踪的指令后
node dist/cli.js home status "$BOT_ID" --dir "$HOME_COPY" --json
node dist/cli.js home diff "$BOT_ID" --dir "$HOME_COPY" --json
node dist/cli.js home push "$BOT_ID" --dir "$HOME_COPY" --json
```

同步不跟随链接，不自动上传。审批后再 `pull`。新建、删除和原子移动文件用带 `baseVersion` 的 Home API。模型连接只登记元数据，API 密钥引用填 UUID，不填密钥。使用[独立 Runner](../apps/runner/README.md#connect-a-runner)时，在空间设置配对设备，然后在「Bot → Agent」选择 Runner 和本机配置。向导接入后仍须设备所有者在本机批准；聊天无需项目，代码工作须另行核准项目和[仓库来源](../apps/runner/README.md#register-a-project-source)。配对码和账号凭证不得出现在证据中。**未经授权不要启动真实模型。**

由已接受指派的 Bot 调用 `POST /api/v2/issues/:ref/dispatch`，提交 `bindingId` 和当前 `version`，有效期五分钟。`DELETE` 同路径撤回未领取的请求。设备凭证只能配对后上报环境和领取授权，不能当业务令牌。Run 凭证仅可用于该次执行的心跳、检查点、提交、完成和取消。停止后核实外部进程和本地工作树，不能将平台撤权当作设备已终止。

## 人类与 Agent

以下仅适用于未切换的 v1 空间。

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

v2 在映射 JSON 中使用 `identities` 将来源账号显式对应到成员 UUID。`draftBots` 可按来源账号给出 `{ "name": "原报告人", "username": "retired" }`。同一账号不可填两处。预演不会创建成员。检查身份列表并勾选草稿授权后才可确认，等价于确认请求传 `createDraftBots: true`。新草稿无权限，不能代替正式业务成员执行。没有可靠身份的记录保留历史署名。不按显示名猜测账号。

## Bot 升级预检

只在隔离副本操作。B0 不会把旧 Agent 写成 Bot，不执行 `upgrade apply`。快速复现用 [verify-koi 的 upgrade 驱动](../.agents/skills/verify-koi/features/upgrade.md)。手工检查按以下顺序进行。

1. `pnpm build` 后，单独向检查进程提供 `KOI_LEGACY_COPY_URL`，指向仅含原七份迁移的副本，以能完整读取该副本的对象所有者运行 `node dist/preflight.js`。工具不读取 `.env`，只执行只读快照查询，核对七份校验和。在离线只读事务中，`row_security=off` 使查询遇到 RLS 过滤时直接失败，不给检查账号授予绕过权限。返回 `plans`、全局 `orphanProfiles` 和 `blocked`。输出含成员名称和 ID，按私有资料处理。不要把连接串、完整报告或凭证放入证据。
2. 保留未改动的副本。在另一个克隆库配置迁移和应用连接，执行两次 `pnpm db:migrate`。第八份迁移添加 `bots`、`agent_configs`、`legacy_identity_map`，第九份添加权限受限的检查函数。迁移器将 `identity-facts.sql` 嵌入第九份 SQL 后计算校验和，它与离线工具共用同一查询。后续脚本逐项增加 Bot 业务表。重复运行应显示[完整清单](../tooling/migrations.ts)内所有脚本 `unchanged`。
3. 停止该克隆库的普通 API 和 Worker。只启动 `KOI_UPGRADE_MODE=preflight node dist/api.js`。此开关仅约束本进程，不会停止其他实例。启用时拒绝 v1 业务写入、Runner 连接和轮询，允许登录、登出和读取；同配置的 Worker 不启动调度，记录原因后退出。Compose 也向 API 和 Worker 传递此变量；仅对隔离副本重建服务，不能靠修改环境文件改变已运行进程。未设置时，旧版业务仍可用。检查 `/api/v2/capabilities` 中的 `stage: preflight`、`upgrade-preview` 与 `legacyWrites: false`，契约见 `/api/v2/openapi.json`。
4. 选择有全部项目访问权的人类空间管理员。在 **设置 → 成员 → Bot 身份升级** 预览和核验，或用同一空间的管理凭证配置 `API_URL`、`WORKSPACE_ID`、`API_TOKEN` 后运行下列命令。CLI 不读数据库。

```sh
node dist/cli.js upgrade check --json
node dist/cli.js upgrade plan --target bot-model --json
node dist/cli.js upgrade verify --plan <计划ID> --json
```

`check` 和 `plan` 返回同一空间快照。`verify` 重新计算，不保存或执行计划。角色、成员、指派、凭证、绑定、规则、执行、作业或事件变化可能使原计划失效。收到 `409 UPGRADE_PLAN_STALE` 时重新预览。`ready` 仅表示该空间本轮未发现阻断项，不能替代全局孤立资料检查、凭证撤销、备份恢复和切换审批。`403` 时核对主体、凭证范围和项目拒绝；`API_VERSION_UNSUPPORTED` 时核对服务端与客户端版本，不自动退回 v1 写入。

## 隔离副本演练

先完成上面的只读检查，保留原始快照。**不要对原实例运行。** 停止副本全部服务和写入者。操作进程使用具备副本管理权的非 `app` 账号，单独注入 `KOI_LEGACY_COPY_URL`（`127.0.0.1`、显式非 5432 端口、库名 `legacy_` 或 `koi_upgrade_` 开头、无查询参数）、`KOI_APPROVED_COPY`（完整副本库名）与 `KOI_UPGRADE_MODE=preflight`。CLI 不接触数据库。以下独立工具只用于受控演练，每个空间提供一个最新计划摘要，多空间重复 `--plan`。

```sh
node dist/bot-upgrade.js apply --plan "$PLAN_A" --plan "$PLAN_B"
node dist/bot-upgrade.js verify --plan "$PLAN_A" --plan "$PLAN_B"
```

缺计划、校验和不符、阻断项或过期计划都应停止。整批事务失败先检查回滚，源数据有变化先重新预检；同一批已提交计划重试不会再次创建映射。开放任何写入前核对身份映射、项目拒绝、旧令牌撤销和负责人。`VERIFY_FAILED` 不可跳过，使用保留的干净副本重演。此工具不是在线升级或覆盖回滚机制。可用 [bot 驱动](../.agents/skills/verify-koi/features/bot.md) 自动复现。

## 备份、恢复与升级

停写并暂停 Worker。保存应用版本、数据库角色配置、密钥和对象存储版本；密钥必须与数据备份分开保管。准备与数据库兼容的 `pg_dump` 和 `pg_restore`。本地文件后端执行：

```sh
node dist/backup.js backup /secure/new-snapshot
# RESTORE_DATABASE_URL 指向独立的空库，RESTORE_FILE_ROOT 指向不存在的新目录
node dist/backup.js restore /secure/new-snapshot
```

恢复含 Bot 记忆表的备份时，`ADMIN_DATABASE_URL` 必须指向已停写的权威源库。目标库重放源库彻底删除记录，清理会话、业务令牌、配对、设备和执行授权，取消未结束 Run。此操作影响目标库内全部空间；原库不会被修改。源库不可读或对账失败时保持目标离线，丢弃失败副本并重建。不要仅凭旧快照重启。先复核账号与权限、外部集成、队列及其他未覆盖的撤销记录，再重新登录、签发凭证和配对。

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

`CHROMIUM` 可指定本机浏览器。v2 使用 [verify-koi 合成负载预检](../.agents/skills/verify-koi/features/bot.md#合成负载预检)。临时卷预留超过 8 GiB，依次运行 `.agents/skills/verify-koi/verify.mjs load` 和 `.agents/skills/verify-koi/verify.mjs import-scale`。它们与七场景回归各用独立临时 PostgreSQL，退出时删库，保留测量结果。不要直接在日常开发库执行旧版 `tooling/load.ts` 或 `tooling/import-scale.ts`，直接运行会留下合成数据。见[本地结果与限制](verification/README.md#bot-重构本地验证)。

### 验证产物

- **本机**：`pnpm screenshots` 和 `pnpm browser` 的截图脚本按进程新建 `.audit/screenshots/run-…/`，首次截图时打印目录。隔离验证使用 [verify-koi](../.agents/skills/verify-koi/SKILL.md)，取证路径为本轮 `starting.proof`（`.audit/verify-koi/run-…/`）。建议保留 7 天；确认没有待排查问题后手动清理对应运行目录，不批量删除 `.audit/`。
- **仓库**：维护[验收摘要](verification/README.md)、[产品截图](screenshots/index.html)和复现脚本。更新截图时，逐张核对合成数据和界面，确认不含凭证、个人信息或内部地址，再手动替换 `docs/screenshots/` 中的对应图片。普通测试不得改写文档。
- **CI**：[工作流](../.github/workflows/ci.yml) 成功后，仅打包指定的合成截图和构建文件 SHA-256 清单。默认分支推送保留 30 天，PR 及其他推送保留 14 天。不上传整个 `.audit/`、`.local/`、失败页面、原始日志或环境文件。
- **发布**：正式验收后，将复核过的报告、必要截图、提交 ID 和对应构建清单随 Release 或受控存储长期保存。CI 的临时产物不代替发布验收。

## Thread 可视化

工单交付图表需要先迁移 `modules/content/submissions` 并更新 API，再在实际领取任务的设备上[更新 Runner 至 1.4.0](../apps/runner/README.md#issue-thread-charts)。仅重启服务端不能更新设备。旧交付只有摘要时，升级后由评审人请求修改，生成新的交付版本。含三张及以上图表的单块报告默认显示摘要，点击「展开」查看。

先在专库执行冻结安装和 `pnpm db:migrate`。新增修订、尝试、会话预览和受限章节迁移；旧纯文本无需改写。使用 [verify-koi 可视化场景](../.agents/skills/verify-koi/features/visual.md) 的 `run visual`，回归会话和执行时使用 `run visual runner bot`。外部模型另行授权。

在已授权的 v2 工作空间中用 `pnpm cli visual discover --help` 查看调用方式。操作目录的 `visual discover` 返回当前组件参数顺序；`visual chart` 构造柱图，`visual validate` 校验，不发布。`chat send` 使用 `content`，`record create` 以评论的 `data.content` 提交。示例正文：

```json
{
  "blocks": [
    {"type":"text","markdown":true,"text":"**本周完成情况**"},
    {"type":"visual","origin":"example","summary":"周一 3 项，周二 5 项。","source":"root = BarChart(\"完成量（项）\", \"days\", \"day\", \"count\")"}
  ],
  "datasets":{"days":[{"day":"周一","count":3},{"day":"周二","count":5}]}
}
```

每条 OpenUI 语句独占一行；只接受命名树、静态参数和已注册组件。可选 `transforms` 以数据集名为键，依次执行 `filter`、`bucket`、`group`、`sort`，只保留物化结果。大于 64 KiB 的已提交正文在列表标为 `contentDeferred`，从原消息或评论的 `/content` 入口按当前权限回读。流式 `append` 提交累计已完成块，不能改写先前块；`finish` 正式提交。重新发布时可用 `previousReportId` 关联同一作者、同一会话中的报告。

共享主体仅写共同可见信息。独立附录通过 `sections: [{projectId, content}]` 传入；只在正式写入时支持，不进入共享摘要，项目授权每次读取重查。不要在共享文字、汇总或图例中暴露附录结论。系统无法从任意自然语言反推其所有来源。无项目的自动聊天结果与流式预览不接收受限附录。

按需将 `KOI_VISUAL_GENERATION`、`KOI_VISUAL_SKILL`、`KOI_VISUAL_SUBMIT`、`KOI_VISUAL_INTERACTION`、`KOI_VISUAL_RENDER` 或 `KOI_VISUAL_MARKDOWN` 设为 `0`；`KOI_VISUAL_DISABLED_COMPONENTS` 接受逗号分隔的组件名。统一更新服务进程配置并重启，重新读取历史报告并检查发现结果、拒写或降级。恢复配置后重启并回读原修订，不回滚 SQL。开关不授予权限，不清除用户已保存的副本。
