# MCP tools

Run from the repository root. Both transports use the public SDK and the same task schemas. Use `discover` to inspect workflows and operations, optionally passing `projectId`, `ref` or `operation`. `issue_actions` reports the server's current snapshot. The server checks authorization again on each operation.

## Connect

For local stdio, configure the host to launch `pnpm exec tsx apps/mcp/index.ts`. Pass `API_URL`, `API_TOKEN` and `WORKSPACE_ID` through the host's protected environment, or use the [CLI profile](../cli/README.md). Only protocol messages go to stdout. Tools take explicit IDs and do not read CLI session selections. File uploads take base64 `content`, never a local path.

For Streamable HTTP, start the adapter with the upstream API origin:

```sh
API_URL=http://127.0.0.1:4310 MCP_PORT=4312 pnpm exec tsx apps/mcp/index.ts --http
```

Connect to `http://127.0.0.1:4312/mcp`. Each request needs `Authorization: Bearer <token>` and `X-Workspace-Id: <workspace-id>`. The adapter verifies the pair with `/me`. It does not use a server profile. The default `MCP_HOST` is loopback. Use TLS and a trusted reverse proxy for off-host access. Browser requests with an Origin header require the exact `MCP_ALLOWED_ORIGIN`.

Add `--extended` to expose additional project, admin, automation, runner and import-report tools. Credential issuance and import writes stay in the CLI. A larger tool list grants no extra privileges. Tool results contain `structuredContent` and JSON text. Business errors set `isError` and return `error.code` and `error.recovery`.

## Bot workspaces

Start the adapter with `--v2` or `KOI_API_VERSION=v2` for either transport. Use `pnpm exec tsx apps/mcp/index.ts --v2 --extended` for stdio. Add `--http` for Streamable HTTP. An HTTP client can send `X-Koi-Api-Version: v2` to reject a mismatched adapter. The default is v1. An incompatible v2 API exposes only `capabilities` and `discover` for diagnosis. Restart the adapter after an upgrade.

`discover` returns the active tier, capabilities, and operation names. Pass `{"operation":"bot_get"}` to inspect its input schema. The core tier includes `member_list`, `bot_list`, `bot_get`, `issue_actions`, `issue_update`, and `issue_claim`. The extended tier adds `bot_create` and `bot_update`. Neither tier accepts session cookies or issues Bot tokens.

Example tool calls for an authorized human and an active Bot:

```json
[
  {"name":"bot_create","arguments":{"name":"Atlas","username":"atlas","state":"active"}},
  {"name":"issue_update","arguments":{"ref":"ABC-1","version":3,"assigneeId":"<returned Bot UUID>"}},
  {"name":"issue_actions","arguments":{"ref":"ABC-1"}}
]
```

Use the current issue version and returned Bot ID. Connect as the assignee for `issue_accept` or as an eligible actor for `issue_claim` on an unassigned issue. Both tools take `ref` and an optional `idempotencyKey`.

## Runner onboarding

Use `--v2 --extended`. Pass `{"operation":"bot_agent_add"}` to `discover` to inspect the permitted inputs.

1. Read `bot_onboarding` with `botId`. Use `device_list` to inspect visible Runners and `runner_agents` with `runnerId` to get profile keys and fingerprints. Request a rescan with `runner_update` and `{"id":"<Runner UUID>","action":"scan"}`.
2. Link the selected Runner with `bot_runner_link` and `botId`, `runnerId`. Save an optional draft with `bot_agent_draft`.
3. Call `bot_agent_add` with `botId`, `runnerId`, `profile` and `fingerprint`. If `pending` is true, stop. The appropriate owners must review the request outside MCP. Check `bot_onboarding` before repeating the same request with a new `idempotencyKey` after approval.
4. Use `bot_agent_update` to set the default, rename, pause, resume or detach an Agent. Use `bot_runner_update` for a Bot link. `runner_update` can request a scan, rename, pause, resume or revoke platform access. It cannot lift a local pause.

MCP cannot issue or exchange device credentials, grant access, configure manual placements, bind projects directly, or authorize directory changes. It rejects `consent` and `directWrite`. A stale fingerprint returns `PROFILE_CHANGED` with `error.next.operation` set to `runner_agents`. Inspect the current profile before retrying.

## Verify the workflow

Use a disposable test project with a member who can create and claim issues, available execution capacity, and another eligible reviewer. Set `API_URL`, `API_TOKEN`, `WORKSPACE_ID`, `PROJECT_ID` and `REVIEWER_ID`. Each command creates an issue and attachment, runs a synthetic Node test, checks a retried claim, suspends for a blocker, resumes, submits evidence, and finishes the run. The review stays open. The JSON result identifies the issue, actor, run, reviewer, submission, entry points and event history.

```sh
pnpm exec tsx apps/cli/smoke.ts
pnpm exec tsx apps/mcp/smoke.ts
pnpm exec tsx apps/cli/smoke.ts --rest
pnpm exec tsx apps/mcp/smoke.ts --mixed
MCP_URL=http://127.0.0.1:4312/mcp pnpm exec tsx apps/mcp/smoke.ts
```

The default MCP smoke uses the official v2 client over stdio. Set `MCP_URL` only for a trusted endpoint. `--mixed` starts through the CLI, reads context and saves a checkpoint through MCP, handles the blocker over REST, and returns to the CLI for review submission. The REST-only option uses the public TypeScript SDK without invoking the CLI or MCP. These are entry-point checks, not a substitute for real external-agent validation under AC-30.
