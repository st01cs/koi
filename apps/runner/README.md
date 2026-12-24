# Independent Runner

## Pair a v2 device for a Bot workspace

Use `version: "v2"` for B3 and B4 device execution through B8. Without `version`, the runner uses the legacy Agent protocol below. Never put a human, Agent or Bot token in v2 configuration.

1. Use a dedicated Linux account with Git, Bubblewrap, user namespaces and the approved engine CLI. Keep the config and state outside all checkouts and system runtime mounts. Use a private parent directory with mode `0700`. Apply host network limits before allowing any execution. Bubblewrap shares the host network.
2. Have a human administrator register a device via `device register` in the v2 workspace. Copy its ID and single-use code into a private file with mode `0600`. Use an HTTPS origin or loopback HTTP. Set `bindings` to `[]` for pairing without accepting work.

```json
{
  "version": "v2",
  "baseUrl": "https://tracker.example.invalid",
  "workspace": "<workspace UUID>",
  "deviceId": "<device UUID>",
  "pairCode": "<single-use pairing code>",
  "tools": [],
  "bindings": []
}
```

3. Within ten minutes, run `RUNNER_CONFIG=/private/device.json pnpm runner`. Confirm the paired device in `device list` as its owner. Stop the runner and remove `pairCode` from the file. Keep `<config>.state/<deviceId>/credential` private. The runner associates it with the original API origin, workspace and device. For a lost or rejected credential, stop the runner, rotate the device in koi, move the old credential file aside securely and pair with the new code. Keep all worktrees.
4. Only after the owner approves execution, add an entry like this to `bindings` for each authorized project binding. Configure a matching Agent and model connection on the server. Use a committed, dedicated source checkout. Set `tools` at the device level to the approved routing capabilities, for example `["git"]`. The list applies to all bindings. It does not sandbox individual shell commands. Never advertise capabilities that the host cannot safely provide.

```json
{
  "bindingId": "<binding UUID>",
  "repository": "/srv/source",
  "engine": "codex",
  "mode": "worktree",
  "model": "<approved model name>",
  "modelKey": "<provider API key>",
  "timeoutSeconds": 3600
}
```

5. Restart to apply changes. Use `codex` or `claude` with an explicit provider key. The server connection must use `auth: "apiKey"` with an opaque secret reference and no custom endpoint. The runner refuses a different authentication mode rather than silently switching accounts. Only the local binding supplies the key. It receives the selected versions of approved directives and active project memories on stdin, not a bulk Home download. This path does not use a personal login, `trusted-host`, `scratch` or `checkout`. It polls approved bindings in turn with one slot. Only an explicit dispatch by the assigned Bot can supply work. Pairing, reporting and polling use no bearer. The leased bearer stays in memory and authorizes only that run's heartbeat, checkpoint, submission, cancellation and finish.

The runner sends the issue excerpt and approved Home directives to the engine on standard input. It checks the lease before work, every eight seconds during execution and before submission. A rejected or expired lease interrupts the child. Use SIGINT or SIGTERM to stop locally and request cancellation. An offline device cannot confirm a server-side stop. After an interruption or an uncertain submission, reconcile the server result and `<config>.state/<deviceId>/<runId>-*/work` before dispatching again. The submitted worktree reference is local, not a push or a portable checkpoint.

Run `pnpm exec vitest run apps/runner/device.test.ts` for synthetic SDK and child-process tests. They do not invoke a model or verify the host sandbox.

## Legacy Agent runner

Start the API and Worker first. Give the Agent a project role that allows work. As an administrator, create a runner for that Agent, project and adapter. Copy the binding ID and the one-time pairing code. Pair within 15 minutes. A binding is not a business credential.

### Run

For a server deployment, install Git, Bubblewrap and the chosen external CLI in `/usr/local/bin` or `/usr/bin` on a Linux host. The default sandbox needs user namespaces. Give the runner a dedicated OS user and a private state volume outside all checkouts. Mount only trusted runtime files under `/usr`. Do not store credentials in the repository. Use a dedicated checkout with a committed HEAD for each repository authorized for this project.

Create a file outside the repository with mode `0600`. Replace the placeholders below. The base URL is an HTTPS origin. HTTP is accepted only for loopback development. Use the Agent's bearer token, not an administrator token. The Agent token authenticates with koi in both modes. Model credentials stay on the runner host.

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
    "authMode": "api-key",
    "modelKey": "<provider credential>",
    "environment": ["build"],
    "slots": 1,
    "timeoutSeconds": 3600
  }]
}
```

Run `RUNNER_CONFIG=/private/runner.json pnpm exec tsx apps/runner/index.ts`. The adapter is `codex` or `claude`. After pairing, remove `pairCode` from the configuration. Preserve `<config>.state/<bindingId>/credential` across restarts. To relocate a binding's state, set its `home` to an absolute private directory before pairing. If the credential is lost, revoke the binding and create a new one.

### Model authentication

**Server (`api-key`).** Use the configuration above. Existing bindings with `modelKey` and no `authMode` still select this mode. The runner passes the key to `codex exec` as `CODEX_API_KEY` or to Claude Code as `ANTHROPIC_API_KEY`. It does not import a personal Codex profile. Keep the default Bubblewrap isolation for server deployments.

**Local Codex (`local`).** On a single-user machine, remove `modelKey` and replace the adapter and authentication fields in the binding with the following fields. Keep the existing Agent token, binding ID and state. Switching modes does not require pairing again.

```json
{
  "adapter": "codex",
  "authMode": "local",
  "codexHome": "/Users/example/.codex",
  "isolation": "trusted-host",
  "slots": 1
}
```

Use the absolute path to the existing Codex profile, not `~` or the runner's `home`. The directory must be outside the source checkout, owned by the runner user, not a symlink and not writable by other users. Use one binding and one slot. Stop the previous runner before switching. The connection log shows `auth=local` or `auth=api-key`.

Only use local mode for trusted tasks and repositories. Codex can read and update the selected profile, including login state, configured tools and hooks. The runner sets `CODEX_HOME` but keeps a fresh `HOME` and `TMPDIR` for each task. It does not forward shell variables or fall back to `modelKey`. A provider that needs a shell-only credential may not work. Confirm the selected profile supports noninteractive execution before dispatching work.

### Reading the terminal log

The runner logs the first successful poll and each reconnection, not every empty poll. Follow a task by its `job` suffix and issue key. The receipt includes the full dispatch ID; the start line includes the run ID shown in **执行记录**. Timestamps are UTC and `+Ns` is elapsed time since receipt.

During a long job, each successful heartbeat (normally every eight seconds) shows the current stage. This confirms lease renewal, not model progress or test success. A success line appears only after submission, run completion and dispatch acknowledgement. Errors go to stderr with the stage and a short reason. Logs omit task text, credentials, adapter transcripts and result summaries. Review the submitted summary in koi.

### Isolation and recovery

The runner connects over an outbound WebSocket (`/api/v1/channel`) with HTTP polling fallback, checks the current issue, accepts a pending assignment and starts a fenced run. `fields.requiredCapabilities` describes the Agent. `fields.requiredEnvironment` describes the runtime. Dispatch requirements and binding requirements also have to match. The adapter receives a task excerpt on standard input and uses the selected authentication mode. Do not rely on the prompt to enforce a network policy. Network access is **advisory**. Apply egress policy on the host. The default Bubblewrap mode isolates the filesystem and processes. Do not use the explicit `trusted-host` mode for untrusted code or shared accounts. It restricts environment inheritance but does not isolate files or processes.

A successful adapter must print a JSON object with a `summary` string. The Runner refuses raw transcripts and does not upload stderr. It submits a local worktree reference, not a push or proof of tests. Review and transfer changes from `<config>.state/<bindingId>/<runId>-*/work`. Each worktree uses a private bare clone, so its branch is not in the original repository. Keep the whole directory until handoff. No automatic cleanup removes uncommitted changes.

Stop dispatch with the Runner stop action. This revokes all its bindings. Reconnect with a new binding. A revoked or expired lease cannot submit results. An offline process may still be running. Reconcile retained work before retrying an interrupted run.

## Server integrations

Set `AUTOMATION_SECRET` to a private key of at least 32 bytes, or use the deployment's auth secret fallback. Changing that key invalidates existing webhook signatures. `WEBHOOK_DESTINATIONS` is a JSON object mapping a workspace UUID to an array of exact, operator-approved HTTPS URLs without query strings or credentials. Allow only trusted destinations and enforce egress limits outside the process. The receiver needs the workspace header, a scoped bearer and a signed JSON envelope. `signature` is the hex HMAC-SHA256 of `deliveryId.timestamp.payload` using the hook secret. `timestamp` is Unix seconds and `payload` is a JSON string. The receiver accepts a five-minute window. The outbound format is the same. Deduplicate using `deliveryId`, including retries and manual replay.

For GitHub, set `GITHUB_BINDINGS` to a JSON object such as `{"<workspace UUID>":{"owner/repo":"GITHUB_TOKEN_TEAM"}}`. Set the named server variable to a read-only token for that repository. Sync a branch, SHA or PR on demand. Check results apply only to the snapshot SHA. Incomplete results, including lists over 100 checks, fail closed. No GitHub writes or workflow transitions follow a merge.
