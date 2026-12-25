# 在终端处理工作 / CLI

Run from the repository root with the workspace toolchain. Pick an existing workspace, project and bearer credential. Use a personal access token, a v2 Bot token, or a legacy v1 Agent token. Do not put credentials in the repository or command arguments.

```sh
cli() { pnpm exec tsx apps/cli/index.ts "$@"; }
export API_URL=http://127.0.0.1:4310
export WORKSPACE_ID='<workspace-id>' PROJECT_ID='<project-id>'
export CLI_PROFILE=development WORK_SESSION=task-a
cli health --json
cli login --stdin < "$HOME/.private/work-token"
cli config show
cli whoami --json
cli discover --operation issue_update
cli --help
```

`API_TOKEN` supplies a bearer without saving it. `login` verifies that token against `/me` and saves the profile. `logout` removes the local profile, not the server credential or environment variable. Use `--profile` or `CLI_PROFILE` for separate identities. Files under `CLI_HOME` default to `~/.config/work-client` with mode `0600` for profiles. They are not encrypted. Use a protected home directory or inject `API_TOKEN` instead.

Target precedence is flags `--server`, `--workspace`, `--project`, then environment, trusted `.work.json` in the current directory, saved profile, and defaults. Example project file:

```json
{"baseUrl":"https://work.example.test","workspace":"workspace-id","project":"project-id"}
```

Inspect that file before `cli config trust`. Changing the file invalidates trust. Project files cannot contain credentials. Saved tokens stay on their original server. Environment tokens require a matching `API_URL`, which defaults to the local origin above. Use TLS outside loopback.

## Bot 工作空间 / Bot workspaces

Create a workspace with `POST /api/v2/workspaces` and `{"name":"Example"}` in a human REST session. The CLI uses bearer tokens and does not import cookies. Select the resulting workspace and its credential before running these commands.

`bot` commands always use v2. Shared commands default to v1. Use `--v2` or set `KOI_API_VERSION=v2` for a Bot workspace. The CLI keeps v1 and v2 work sessions separate. It never translates `agent create` into a Bot or an execution configuration.

```sh
cli --v2 capabilities --json
cli bot create --name Atlas --username atlas --state draft --json
cli bot list --json
cli bot get "$BOT_ID" --json
cli bot update "$BOT_ID" --version 1 --state active --json
cli --v2 member list --json
cli --v2 discover --operation issue_update --json
cli --v2 issue update ABC-1 --version 3 --assignee-id "$BOT_ID" --json
cli --v2 issue actions ABC-1 --json
```

Use the returned Bot ID and current versions. Creation does not issue a credential. An authorized human administrator can rotate a credential with `cli bot token "$BOT_ID" --scope read --days 7` or revoke it with `cli bot revoke "$BOT_ID"`. Send token output only to a protected secret store. Use an authorized write credential for `cli --v2 issue accept ABC-1` as the assignee or `cli --v2 issue claim ABC-2` on unassigned work. Neither command starts an execution.

## 接入 Runner / Add a Bot Agent

Run `cli bot agent add atlas` in a terminal. Choose a Runner and a discovered profile by number. Check the Bot, Runner, fingerprint and scope. Enter `y` to link the Runner if needed and submit the request. Press Enter at confirmation to cancel without writing. By default, confirmation does not grant access. `--consent true` explicitly approves every requested scope you control. Omit it for separate grant decisions.

Use a Bot username or UUID and a unique Runner name or UUID. In scripts, link the Runner first. Use `--profile` before the command to select your login and after `bot agent add` or `bot agent draft` to select the engine profile. `--engine-profile` also selects the engine profile.

```sh
cli device list --json
cli bot runner link atlas --runner macbook-pro --json
cli runner update --runner macbook-pro --action scan --json
cli runner agents --runner macbook-pro --json
cli bot agent draft atlas --runner macbook-pro --profile codex-default --step 2 --json
cli bot agent add atlas --runner macbook-pro --profile codex-default --default --non-interactive --json
cli bot onboarding atlas --json
```

`--json`, `--jsonl`, `--input` and `--non-interactive` never prompt. The CLI looks up the current fingerprint unless you pin one with `--fingerprint`. On `PROFILE_CHANGED`, inspect `runner agents` before changing the pin. Use `--project-id` to request project scope. Onboarding ignores saved or inherited project defaults.

For `bot agent add` or `bot agent update ... --action map`, use `--project-scope '{"type":"selected","projectIds":["<project-uuid>","<second-uuid>"]}'` for scratch work. `{"type":"workspace","workspaceId":"<workspace-uuid>"}` explicitly includes future projects in that workspace. `{"type":"none"}` removes work access. A repository requires one selected project. After approval in koi, the device owner reviews the requested permissions with `koi-runner approve` once.

`pending: true` means the server recorded a request, not an Agent. Authorized people review its scope in `device list` and decide independently. For example, a device owner can run `cli runner grant "$RUNNER_ID" "$REQUEST_ID" --action approve --grants device,account` or use `--action deny` without `--grants`. Project access needs a separate `project` grant. After approval, repeat the same add operation with a fresh idempotency key. For a network retry of an unchanged write, reuse the original key.

A device owner can revoke a single scope with `cli runner withdraw "$RUNNER_ID" "$AGENT_ID" --revoke account`. Other choices are `project`, `background`, and `device` (detach that Agent). `cli work dispatch "$ISSUE" --binding-id "$BINDING_ID" --version "$VERSION" --manual true` authorizes one potentially billable run as a human administrator. This is separate from unattended authorization. MCP cannot set `manual` or grant scopes.

Use `cli bot agent update atlas "$AGENT_ID" --action default` to change the default. Use `pause`, `resume`, `detach`, `cancel` or `stop` with `bot agent update` or `bot runner update` to change the selected scope. `runner update` affects platform state only. It cannot grant local access or clear a local pause.

## 工作流程 / Work on an issue

```sh
cli brief --lang zh
cli inbox --lang en
cli work next --jsonl --fields id,key,title
cli issue create --title 'Verify totals' --json
cli issue get WEB-1
cli issue update WEB-1 --version 1 --priority High
cli issue actions WEB-1
cli issue claim WEB-1 --idempotency-key claim-WEB-1-attempt-1
cli work start WEB-1
cli work context --budget 32000
cli run heartbeat
cli work memory --summary 'Total now uses addition'
cli work checkpoint --summary 'Unit tests passed'
cli work block WEB-1 --reason 'Missing integration configuration'
cli run suspend
cli work resolve '<blocker-id>' --answer 'Configuration installed'
cli run resume
cli work context
cli work submit --summary 'Fixed addition' --artifacts 'commit:abc' \
  --evidence '["node --test passed"]' --reviewer-id '<other-member-id>'
cli run finish
cli events --after 0 --jsonl --follow
```

Substitute actual IDs and versions. Run external work and tests yourself. Send heartbeats while executing. Read the updated context before acknowledging a revision change with `--revision`. Submission requests review. It does not approve the result or complete the issue. Reviewers use `submission review <id> --decision changes|approve`. `work decision`, `work handoff` and `work approval` create requests. A recipient can use `work resolve <id> --answer ...` or `--accept true|false`.

`work start` stores the issue and run locally. Commands accept an explicit positional ID or a named flag such as `--run-id`. Omit that ID to use the current session. Switch with `session use <issue> --run-id <run>`, inspect with `session show`, or forget the local selection with `session clear`. Each slot belongs to a directory, server, workspace, profile and credential. Use `--session` or `WORK_SESSION` in scripts and separate terminals. The default uses the terminal device or parent process, which can change under wrappers. Switching or clearing a slot never changes a lease.

## Jira 导入 / Import

```sh
cli import preview --source dc --file /private/sample.csv --json
cli import report '<job-id>' --offset 0 --limit 100
cli import confirm '<job-id>'
cli import report '<job-id>'
cli import lookup --key OLD-1
```

Use `--source cloud` for Jira Cloud. Add `--mapping '{"statuses":{"Open":"To Do"}}'` as needed. For API import, supply `JIRA_TOKEN` through the process environment and replace `--file` with `--mode api --url <https-origin> --project-key <key>`. Cloud also needs `--email`. Use only approved sources. Wait for `preview` before confirmation and `completed` before reading final counts. The worker must be running. Use `pause`, `resume`, `retry` or `enable` with the job ID as separate actions. `enable` opts imported issues into future automation.

## 输出与恢复 / Output and recovery

Use `--help` on a group or command to list inputs. `--input -` reads a JSON object from stdin. Individual flags override its properties. Lists accept JSON arrays or comma-separated strings. Use `--custom-fields` for issue fields and `--fields` to select top-level result columns. Write commands accept `--idempotency-key`. Reuse the same key and payload only for retries. `--non-interactive` never approves a request.

`--json` writes one result to stdout. `--jsonl` emits one row per list item or one object for a single result. `events --follow --jsonl` polls by sequence. Resume with `--after <seq>`. Failures go to stderr as `{error:{code,status,message,details?,retryable,recovery}}`. Exit codes are `0` success, `2` invalid arguments, `3` authentication or permission, `4` conflict, `5` temporary failure, `1` other errors. Refresh before retrying a version conflict. Choose another issue after a claim conflict. Stop on a stale lease.

See the [MCP guide](../mcp/README.md) for all four [AC-28](../../docs/prd/acceptance-criteria.md) smoke commands.
