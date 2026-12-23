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
