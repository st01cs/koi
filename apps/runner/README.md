# Independent Runner

## Issue Thread charts

Upgrade the API and apply `modules/content/submissions` before upgrading the paired device to 1.4.0. Stop the old process and replace its binary. Keep its account, grants and state directory. Confirm `koi-runner --version`, then restart the original user service or run `koi-runner run` in the foreground. An API restart alone does not update devices.

For eligible work items the lease enables `koi-visualize`. The engine returns one JSON object with `summary` and optional `content`. Only the Runner submits it. A plain-text request, disabled generation or an older server keeps the summary-only path. Existing submissions are not regenerated. Request changes on the previous delivery to generate a new version.

Since 1.4.1, failed runs report a safe reason code. `VISUAL_NOT_ENABLED` means the engine returned content without an enabled visual response channel. Check the API build, migration, generation settings and text-only requests. `UNSAFE_RESULT` covers other malformed or sensitive results. `ADAPTER_FAILED` indicates an engine process failure. For `LEASE_LOST` or `SUBMISSION_UNCERTAIN`, reconcile the server run and submission history before retrying. Never paste engine output or credentials into the Thread.

## Connect a Runner

Use `koi-runner` from the package or `pnpm runner` from source. The standalone executable includes Node. Install the selected engine separately. Use an account that can access only the intended files. For isolation, use macOS with sandbox-exec or Linux with Bubblewrap and user namespaces. Apply host network policy separately.

1. In workspace settings, register a Runner and copy the connection command. Or run `koi-runner connect --url https://tracker.example.invalid` and paste that command at the hidden prompt. Only HTTPS and loopback HTTP origins are accepted. Prefer the hidden prompt to keep the one-time code out of shell history.
2. Keep the terminal open. Interactive pairing sends heartbeats while you decide whether to switch to a user service. Press `n` to stay in the foreground or use `--foreground` to skip the prompt. Noninteractive pairing reports once and exits unless you specify `--foreground` or `--background`. Pairing does not authorize work.
3. In Web, attach an Agent and choose chat, work items, or code. In another terminal run `koi-runner approve` **once**. If several Agents are listed, enter a number. Check the Bot, Agent, workspace, project keys, environment and background limit before confirming. Press Enter to decline. If the assignment has not arrived, wait for the next report and check `koi-runner agents` for `state: assigned`. Chat and explicit tests require isolation. Use `koi-runner deny --agent 1` to withdraw that Agent’s local approval.
4. Check `koi-runner status` for the process, last contact and local pause. `doctor` checks isolation without inference. `scan` refreshes the local inventory. The daemon scans at startup, on remote request and every ten minutes. Inventory expires after seven days. The adapter checks the source again before execution.

The state directory defaults to `~/.koi/runner`. Set `KOI_RUNNER_HOME` before pairing for a separate installation. Keep one workspace and device per directory. The directory must belong to you with mode `0700`. Private files require `0600`. Never copy device credentials between machines. Renewal starts within the last day of the credential lifetime. Stop the daemon before manual `renew`. A lost renewal response leaves a pending replacement that the next attempt checks. Rotate the pairing code in Web to pair the same device again. Approve its Agents again.

## Paired but offline

Upgrade the server and apply the rework migration before updating the Runner. Version 1.3.0 advertises `supportsRework`. Older devices can still take ordinary work, but `REWORK_UNSUPPORTED` prevents them from repeating a task without its review. Rework includes feedback, the previous public result and references, not extra permissions. Keep the existing pairing and local grants.

The server marks a Runner offline after two minutes without a report. A `connect` process waiting at the service prompt in 1.1.4 can still be offline. Stop the old process and upgrade to 1.3.0. Run `koi-runner run` as the same user. Do not pair again. A slow startup scan sends a heartbeat without accepting work until local checks finish.

`koi-runner agents` separates discovered tools (`inventory.profiles`) from assigned Agents (`agents`). The top-level `approved` means at least one listed Agent has a matching local grant. For the chosen Agent, `approved` means account access. Check `workApproved`, `approvedProjects` and `backgroundApproved` separately. Local approval does not prove the Runner is online or that the platform permits execution. `no_assignments` means no eligible assignment came back. Check the Bot is active and the Agent is attached. For `stopped`, `awaiting_report`, or `stale`, check the process and its last report first.

## Codex live test fails on macOS

`ready` confirms discovery, not execution. Runner 1.1.7 allows the macOS system services that Codex needs to synchronize managed preferences and verify HTTPS certificates. A successful loopback HTTP request does not verify this TLS path. The explicit test accepts only `OK` or a JSON summary containing exactly `OK`. Normal chat and work still require JSON.

1. Stop the old Runner. Install 1.3.0 and check `koi-runner --version`. Run `koi-runner run` in the same account with the same state directory.
2. In **Bot → Agent → Diagnostics**, check the Runner is online and the account is approved. A live test can incur charges. If authorized, click **Run test** once.
3. If execution fails, check the foreground terminal. `ADAPTER_FAILED` means the tool failed to run or complete. `UNSAFE_RESULT` means the reply failed validation. `PROFILE_CHANGED` or `LOGIN_REQUIRED` means you need to recheck the selected account. Report only the error code and versions, never credentials or raw process output.

A live test can run for up to 60 seconds. Runner reserves 30 seconds before the server deadline for cleanup and reporting. Check which connection failed before retrying:

- `MODEL_NETWORK` means the tool reported waiting for the network. Check the model endpoint, its certificate chain and connectivity from the Runner account. `--ca-cert` controls only Runner access to koi. Do not disable TLS verification.
- `TIMEOUT` means the execution budget ran out. `INSUFFICIENT_TIME` means Runner did not start a new call because only the reporting reserve remained.
- `Retrying result report` refers to delivery to koi, not a second model invocation. `HTTP_503` identifies an HTTP response. `NETWORK` means the request failed to connect or complete. `REQUEST_TIMEOUT` means the Runner request exceeded its time limit. Do not start a second test while the first is pending.

## Codex is missing from Add Agent on macOS

`Paired` confirms that the server accepted the device. It does not confirm discovery or keep the Runner online. Do not pair again or run `approve` to refresh the list.

1. Run `koi-runner --version` and `koi-runner status` as the user who paired the Mac. For Homebrew Codex, upgrade to 1.1.1 or later. Stop the old process before replacing it. Keep the same Runner home.
2. If `paired` is true and `running` is false, run `koi-runner run` and keep the terminal open. Alternatively, use `koi-runner start` to install and start the user service. Check **Add Agent** after the first `Reported to koi` message.
3. Run `koi-runner scan` in another terminal to inspect local results. This command alone does not keep a connection open. A `login` profile means discovery worked but the account is not ready. Approve execution only after attaching the Agent.
4. If the list is empty, check `command -v codex` and `codex --version` as the Runner user. A user service does not load shell startup files. If Codex lives in a custom directory, list the absolute directory in `sources.json` under `directories`. This replaces the default search paths. Restart the Runner and check again. Do not make the executable writable by other users.

## Codex appears as unsupported

`unsupported` means a local check failed. It does not imply an outdated Codex. Stop the old Runner, install Runner 1.1.4 or later and run `koi-runner run` as the same user. Keep the existing Runner home. The terminal prints `Local check` with a reason and a hint. `koi-runner scan` also includes the reason in local JSON. The device report omits it.

Runner 1.1.4 lets Codex interpret the selected provider instead of rejecting unfamiliar options. For example:

```toml
model_provider = "relay"

[model_providers.relay]
name = "Team relay"
base_url = "https://relay.example.invalid/v1"
wire_api = "responses"
requires_openai_auth = true
query_params = { region = "example" }
env_http_headers = { "X-Team" = "TEAM_HEADER" }
```

Keep your actual approved service and authentication method. Do not copy the example URL. For a dedicated environment key, replace `requires_openai_auth = true` with `env_key = "RELAY_API_KEY"`. Only the Runner process needs access to that variable. If it is missing, the profile needs login. The Runner will not substitute another key or a login file. Do not share your configuration or credentials to troubleshoot discovery.

Scanning does not run provider authentication commands or contact the service. `ready` means the local checks passed, not that the installed Codex accepts every option, credentials work or quota is available.

At execution the Runner builds a private, temporary `config.toml` from the selected provider only. It does not import unrelated providers, plugins, MCP servers or tool permissions. Static and environment headers and inline bearer tokens are passed through private child environment variables. Other provider options, including command arguments and query parameters, can be present in the temporary file. Prefer environment references for secrets.

Review the destination origin shown by `koi-runner approve`. If the provider uses `auth`, verify the command in your local configuration before confirming. Noninteractive approval requires `--allow-provider-command` for these providers. The command runs under the engine's isolated environment, not your interactive shell. Changing the provider settings or referenced credentials requires reconfirmation.

- `CUSTOM_PROVIDER`: check that `model_provider` matches a named entry in `model_providers`. The built-in `openai` needs no entry.
- `CUSTOM_ENDPOINT`: use an HTTPS base URL without user info, query or fragment. Plain HTTP requires loopback and an explicit port. Check for conflicting base URL overrides.
- `PROVIDER_AUTH`: check `env_key` and `env_http_headers` variable names. Do not combine `env_key` and `experimental_bearer_token`.
- `PROVIDER_OPTIONS`: an earlier Runner rejected extra fields. Check `koi-runner --version`, then restart the upgraded Runner to refresh the device report.
- `NAMED_PROFILE`: the Runner uses the top-level provider, not a separately selected Codex profile.
- `CONFIG_ACCESS`, `CONFIG_INVALID`, `MODEL_INVALID`: check the configuration directory and file permissions, TOML syntax or model name respectively. The file must be at most 256 KiB.
- `AUTH_ACCESS`: check that `auth.json` is a private regular file owned by the Runner user, with no links and mode `0600`. Never send its contents to koi.
- `VERSION_CHECK`, `PROBE_FAILED`: verify `codex --version` and local account access under the Runner user.

After fixing the cause, refresh discovery in **Add Agent** while the Runner is online. No new pairing is needed.

## Private HTTPS for LAN tests

For [local HTTPS](../../docs/runbook.md#wi-fi-测试-httpsmacos), verify the exported **public** CA fingerprint against `pnpm lan:cert` on the server. With Runner 1.1.0 or later, substitute the actual HTTPS origin from `pnpm lan:status`:

```sh
koi-runner connect --url https://192.168.1.20:8443 --ca-cert ~/Downloads/koi-test-ca.crt
```

Paste the Web connection command into the hidden prompt. Supply `--ca-cert` locally, never in the pasted text. Use one current, self-signed PEM root certificate, not a key or a bundle. This Runner process uses that root instead of its default roots and still checks the server identity. Successful pairing stores the public certificate with the private device session. Foreground runs, the per-user service and `renew` read the same session; they do not depend on the original file or modify system trust. `status` reports `customCA`. Disconnecting clears that trust along with pairing and approvals. If the root or origin changes, verify the new fingerprint and pair again. Normal server certificate renewal under the same root needs no action.

## Register a project source

Register a source locally before choosing the repository alias in Web. A scan lists only immediate Git children of the selected directory. It does not enroll them. Use a unique alias per source. Only run `clone` with an explicitly approved local Git source or public HTTPS URL. It creates a disconnected snapshot under the given storage parent. No SSH, credential helpers, redirects or automatic fetch. Approve the printed local path for the Agent separately. For private remotes, use an already authorized local checkout instead.

```sh
koi-runner repository scan --path /srv/approved
koi-runner repository add --alias demo --path /srv/approved/demo
koi-runner repository clone --from /srv/approved/demo --alias snapshot --path /srv/storage
```

Alternatively, create `sources.json` in the private state directory. Set mode `0600`. Replace the example paths with absolute local directories outside the Runner state directory.

```json
{
  "repositories": [
    {"alias": "demo", "path": "/srv/approved/demo"},
    {"alias": "direct", "path": "/srv/approved/direct", "directWrite": true}
  ]
}
```

The Runner reports aliases, never local paths. Registration grants no execution. `directWrite` advertises checkout capability only if the isolation probe succeeds. `directories` optionally replaces the executable search path with an array of absolute directories. `extra` accepts local profiles as defined by `localSource` in [discovery.ts](discovery.ts). Use an environment variable name in `keyEnv`, never a secret value. A service does not inherit your shell's login environment.

## Approve the requested scope

Runner 1.2.0 combines the requested permissions in one interactive `koi-runner approve`. No project ID or path is needed. A new confirmation replaces the previous local grant. Declining leaves it unchanged. If Web replaces the project scope, the old local grant cannot authorize the replacement.

- **Chat only:** no work items or repository. With a current project, the wizard instead defaults to **Work items** for that project alone.
- **Work items:** select one or more projects, or explicitly include all current and future projects in this workspace. The latter covers isolated scratch only. New eligible projects use the original 30-day deadline, not a fresh 30 days. Project exclusions still apply.
- **Code:** one project and one registered alias. Check the resolved local path. Worktree is the default. Direct checkout also needs Web consent, local `directWrite`, OS isolation and typing `write` at the interactive prompt.
- **Background:** off by default. Review the daily limit separately. Old grants keep only their exact bindings, never expand to new projects and require fresh interactive consent for background work. Upgrade the server and Runner together; keep the paired state directory.

For scripts, `koi-runner approve --agent 1` grants account access only and does not erase matching project access. The following explicit forms pin one binding, **not** the whole requested scope, and do not grant background access:

- Scratch: `koi-runner approve --agent 1 --project PROJECT_ID`.
- Worktrees require `koi-runner approve --agent 1 --path /srv/approved/demo`. The default baseline is `HEAD`. Supply `--baseline REF` or repeat `--snapshot RELATIVE_FILE` to include specific local files.
- Direct writing requires both Web consent and `koi-runner approve --agent 1 --path /srv/approved/direct --direct-write`. Use a clean Git checkout or empty directory. Review changes in the original directory.

The canonical directory, filesystem identity, alias, project, mode and binding must match. A missing or replaced directory stops project approval. `--trusted-host` permits unsandboxed non-checkout work if isolation is unavailable and server policy permits it. Never use it on a shared machine or for untrusted code.

## Control the local process

`pause` stops new work. Use `pause --minutes 30` for timed recovery or `resume` to clear the local pause. Remote resume does not clear it. `run` starts the foreground process. `start` and `restart` install or update the per-user LaunchAgent or systemd unit. `stop` stops the user service or foreground daemon. `disconnect` and `uninstall` stop and remove the managed service and clear local pairing and approvals. Revoke server access separately in Web. Remove the executable with its package manager.

`cleanup` previews retained runs. With the daemon stopped, use `export --run RUN_ID --to FILE.tar` to save retained work into a new private archive. Review it before sharing. Direct mode exports change metadata, not the original checkout. `cleanup --apply` removes only empty work directories after 24 hours for success or seven days for failure or interruption. Nonempty work stays for manual handoff.

## Verify access

On an isolated Runner, approval enables sync of published directives to `WORKSPACE/DEVICE/bots/BOT/AGENT/` under the state directory. `Memory.md` is an index. Selected memory entries travel only with authorized work. `agents/AGENT/INSTRUCTIONS.md` maps to the selected Agent’s private `INSTRUCTIONS.md`; only Claude receives `CLAUDE.md`. Do not edit the mirror. Back up conflicting changes separately, reconcile through Bot Home approval and restore the previously synced file before retrying. Diagnostics issue no model request until the user confirms a test.

Assignment alone does not start a run. A passed live test and `agents[].approved` indicate account access, not project approval. To run a non-code issue once:

1. If the issue’s project is not covered yet, expand the Agent in Web, choose Work items and select the intended projects. Saving replaces any previous project mapping.
2. If local approval is still needed, wait for the updated assignment, run `koi-runner approve` and check the project keys. Keep background off for a manual run. Refresh Web and check **Work items** is ready for this project.
3. As a human administrator, enter the assigned issue key and choose **Run once**. For a pending assignment the prompt also requests permission for the Bot to accept it on pickup. Charges may apply. Check **Delivery** for the run and submission. A queued request is not a running task. If the issue changes before pickup, review the new version before authorizing again.

This does not turn on background execution. In workspace settings → Runner, the device owner may withdraw one Agent’s account, project, device or unattended access. Re-enroll after account replacement. On a replacement machine, pair a new device, sign in and approve its own sources, attach a new Agent, and verify it before changing the default and draining the previous Agent. Never transfer local authorization files.

## Build a local package

Run `pnpm exec tsx tooling/package-runner.ts` with Node 26 on each target platform. The default `.audit/runner-package/` contains the executable, archive, checksums and a local Homebrew formula. macOS also produces a `.pkg`. These are local builds, not notarized releases. To upgrade, stop the Runner, verify the new archive against a trusted checksum, replace the binary at its existing path and restart. Keep the state directory.

For containers, build from the matching Linux package with `docker build -f packaging/runner/Dockerfile .audit/runner-package`. Provide the engine and isolation dependencies in your deployment image. Mount private state at `/home/runner/state` for UID 10001. Use `connect --foreground` for initial pairing and `run` on restart. Let the container manager handle restarts.

## Earlier binding-based v2 configuration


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
