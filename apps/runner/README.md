# Independent Runner

Start the API and Worker first. Give the Agent a project role that allows work. As an administrator, create a runner for that Agent, project and adapter. Copy the binding ID and the one-time pairing code. Pair within 15 minutes. A binding is not a business credential.

## Run

Install Git, Bubblewrap and the chosen external CLI in `/usr/local/bin` or `/usr/bin` on a Linux host. The default sandbox needs user namespaces. Give the runner a dedicated OS user and a private state volume outside all checkouts. Mount only trusted runtime files under `/usr`. Do not store credentials in the repository. Use a dedicated checkout with a committed HEAD for each repository authorized for this project.

Create a file outside the repository with mode `0600`. Replace the placeholders below. The base URL is an HTTPS origin. HTTP is accepted only for loopback development. Use the Agent's bearer token, not an administrator token. Supply the selected provider's `modelKey` locally. The API never receives it.

```json
{
  "baseUrl": "https://tracker.example.invalid",
  "workspace": "<workspace UUID>",
  "bindings": [{
    "bindingId": "<binding UUID>",
    "pairCode": "<one-time pairing code>",
    "token": "<agent bearer>",
    "repository": "/srv/source",
    "adapter": "codex",
    "modelKey": "<provider credential>",
    "environment": ["build"],
    "slots": 1,
    "timeoutSeconds": 3600
  }]
}
```

Run `RUNNER_CONFIG=/private/runner.json pnpm exec tsx apps/runner/index.ts`. The adapter is `codex` or `claude`. After pairing, remove `pairCode` from the configuration. Preserve `<config>.state/<bindingId>/credential` across restarts. To relocate a binding's state, set its `home` to an absolute private directory before pairing. If the credential is lost, revoke the binding and create a new one.

## Isolation and recovery

The runner connects over an outbound WebSocket (`/api/v1/channel`) with HTTP polling fallback, checks the current issue, accepts a pending assignment and starts a fenced run. `fields.requiredCapabilities` describes the Agent. `fields.requiredEnvironment` describes the runtime. Dispatch requirements and binding requirements also have to match. The adapter receives only a task excerpt on standard input, its own temporary home and the configured model credential. Do not rely on the prompt to enforce a network policy. Network access is **advisory**. Apply egress policy on the host. The default Bubblewrap mode isolates the filesystem and processes. Do not use the explicit `trusted-host` mode for untrusted code or shared accounts. It restricts environment inheritance but does not isolate files or processes.

A successful adapter must print a JSON object with a `summary` string. The Runner refuses raw transcripts and does not upload stderr. It submits a local worktree reference, not a push or proof of tests. Review and transfer changes from `<config>.state/<bindingId>/<runId>-*/work`. Each worktree uses a private bare clone, so its branch is not in the original repository. Keep the whole directory until handoff. No automatic cleanup removes uncommitted changes.

Stop dispatch with the Runner stop action. This revokes all its bindings. Reconnect with a new binding. A revoked or expired lease cannot submit results. An offline process may still be running. Reconcile retained work before retrying an interrupted run.

## Server integrations

Set `AUTOMATION_SECRET` to a private key of at least 32 bytes, or use the deployment's auth secret fallback. Changing that key invalidates existing webhook signatures. `WEBHOOK_DESTINATIONS` is a JSON object mapping a workspace UUID to an array of exact, operator-approved HTTPS URLs without query strings or credentials. Allow only trusted destinations and enforce egress limits outside the process. The receiver needs the workspace header, a scoped bearer and a signed JSON envelope. `signature` is the hex HMAC-SHA256 of `deliveryId.timestamp.payload` using the hook secret. `timestamp` is Unix seconds and `payload` is a JSON string. The receiver accepts a five-minute window. The outbound format is the same. Deduplicate using `deliveryId`, including retries and manual replay.

For GitHub, set `GITHUB_BINDINGS` to a JSON object such as `{"<workspace UUID>":{"owner/repo":"GITHUB_TOKEN_TEAM"}}`. Set the named server variable to a read-only token for that repository. Sync a branch, SHA or PR on demand. Check results apply only to the snapshot SHA. Incomplete results, including lists over 100 checks, fail closed. No GitHub writes or workflow transitions follow a merge.
