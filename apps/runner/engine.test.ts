import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { type Engine, scanProfiles } from './discovery.ts'
import { executeLocal, isolationAvailable, type LocalExecution } from './engine.ts'

let home: string, bin: string
beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), 'koi-engine-')))
  bin = join(home, 'bin')
  await mkdir(bin, { mode: 0o700 })
})
afterEach(() => rm(home, { recursive: true, force: true }))
async function fixture(engine: Engine, script: string, env: NodeJS.ProcessEnv) {
  const file = join(bin, engine)
  await writeFile(
    file,
    `#!/bin/sh
case "$*" in
--version) echo '1.2.3';exit 0;;
'login status') [ -L "$CODEX_HOME/auth.json" ];exit $?;;
esac
${script}`,
    { mode: 0o700 },
  )
  const opts = { home, directories: [bin], env }
  const [p] = await scanProfiles(opts)
  expect(p?.status).toBe('ready')
  const input: LocalExecution = {
    root: join(home, 'state'),
    runId: randomUUID(),
    botId: randomUUID(),
    agentId: randomUUID(),
    engine,
    model: p!.model ?? 'local',
    mode: 'scratch',
    profile: p!.key,
    fingerprint: p!.fingerprint,
  }
  return { input, opts }
}
const issue = { key: 'DEMO-1', title: 'Test', description: 'approved', criteria: [] }
const cases = [
  ['codex', 'CODEX_API_KEY', 'exec'],
  ['claude', 'ANTHROPIC_API_KEY', '--print'],
  ['gemini', 'GEMINI_API_KEY', '--prompt'],
  ['opencode', 'OPENAI_API_KEY', 'run'],
] as const
it.each(cases)('AC-RUN-07/08 %s receives only its own key, fixed model and stdin task', async (engine, key, first) => {
  const env = { OTHER_SECRET: randomUUID(), ...Object.fromEntries(cases.map(([, name]) => [name, randomUUID()])) }
  const { input, opts } = await fixture(
    engine,
    `
[ -n "$${key}" ] && [ -z "$OTHER_SECRET" ] || exit 1
[ "$(env | grep -c '_API_KEY=')" = 1 ] || exit 2
[ "$1" = '${first}' ] || exit 3
case "$*" in *--model*fixed*) ;; *) exit 4 ;; esac
grep -q 'approved' || exit 5
printf '{"summary":"ok"}'`,
    env,
  )
  const task = { ...input, issue, model: 'fixed', isolation: 'trusted-host' as const }
  await expect(executeLocal(task, AbortSignal.timeout(5000), opts)).resolves.toBe('ok')
  await expect(
    executeLocal(task, AbortSignal.timeout(5000), { ...opts, env: { ...env, [key]: randomUUID() } }),
  ).rejects.toThrow('PROFILE_CHANGED')
})

it('AC-RUN-07 reuses local auth by reference without inheriting user settings or sessions', async () => {
  const config = join(home, '.codex')
  await mkdir(config, { mode: 0o700 })
  const file = join(config, 'auth.json')
  const secret = randomUUID()
  await writeFile(file, secret, { mode: 0o600 })
  await writeFile(join(config, 'config.toml'), 'model = "selected"\n')
  const { input, opts } = await fixture(
    'codex',
    `
[ -L "$CODEX_HOME/auth.json" ] && [ ! -f "$CODEX_HOME/config.toml" ] && [ -z "$CODEX_API_KEY" ] || exit 1
case "$*" in *--model*selected*) ;; *) exit 2 ;; esac
cat >/dev/null
printf '{"summary":"hello"}'`,
    {},
  )
  await expect(
    executeLocal({ ...input, chat: 'hello', isolation: 'trusted-host' }, AbortSignal.timeout(3000), opts),
  ).resolves.toBe('hello')
  expect(await readdir(join(input.root, 'runs'))).toEqual([])
  expect(await readFile(file, 'utf8')).toBe(secret)
})

it('AC-RUN-09 abort kills the child and releases its account, and the next output cannot echo a key', async () => {
  const { input, opts } = await fixture(
    'codex',
    `
if grep -q 'hold';then sleep 30;fi
printf '{"summary":"%s"}' "$CODEX_API_KEY"`,
    { CODEX_API_KEY: randomUUID() },
  )
  const task = { ...input, isolation: 'trusted-host' as const }
  await expect(executeLocal({ ...task, chat: 'hold' }, AbortSignal.timeout(300), opts)).rejects.toThrow(
    'ADAPTER_FAILED',
  )
  await expect(executeLocal({ ...task, chat: 'secret' }, AbortSignal.timeout(3000), opts)).rejects.toThrow(
    'UNSAFE_RESULT',
  )
})

it('AC-RUN-15 writes inside checkout only or refuses when no sandbox is available', async () => {
  const repo = join(home, 'repo'),
    outside = join(home, 'outside')
  await mkdir(repo)
  await writeFile(outside, 'original')
  const { input, opts } = await fixture(
    'codex',
    `
cat >/dev/null
if cat '${outside}' >/dev/null; then exit 1;fi
if (echo changed > '${outside}');then exit 2;fi
echo written > result || exit 3
printf '{"summary":"done"}'`,
    { CODEX_API_KEY: randomUUID() },
  )
  const isolated = await isolationAvailable()
  const run = executeLocal(
    { ...input, issue, mode: 'checkout', repository: repo, directWrite: true },
    AbortSignal.timeout(5000),
    opts,
  )
  if (isolated) {
    await expect(run).resolves.toBe('done')
    expect(await readFile(join(repo, 'result'), 'utf8')).toBe('written\n')
  } else {
    await expect(run).rejects.toThrow()
    expect(await readdir(repo)).toEqual([])
  }
  expect(await readFile(outside, 'utf8')).toBe('original')
})

it.each(['local', 'env'])(
  'AC-RUN-07 executes Codex against the selected service using only the %s credential',
  async (auth) => {
    const dir = join(home, '.codex')
    await mkdir(dir, { mode: 0o700 })
    const config = join(dir, 'config.toml')
    const text = `model_provider="relay"
model="selected"
approval_policy="never"
[model_providers.relay]
name="Relay"
base_url="https://private.invalid/v1"
wire_api="responses"
${auth === 'local' ? 'requires_openai_auth=true' : 'env_key="RELAY_API_KEY"'}
[model_providers.other]
base_url="https://other.invalid"
[mcp_servers.untrusted]
command="other-tool"`
    await writeFile(config, text, { mode: 0o600 })
    await writeFile(join(dir, 'auth.json'), randomUUID(), { mode: 0o600 })
    const { input, opts } = await fixture(
      'codex',
      `
config="$CODEX_HOME/config.toml"
[ -f "$config" ] && [ ! -L "$config" ] || exit 1
grep -q 'model_provider = "relay"' "$config" || exit 2
grep -q 'https://private.invalid/v1' "$config" || exit 3
if grep -Eq 'other|mcp_servers|approval_policy|synthetic-value' "$config"; then exit 4;fi
[ -z "$RELAY_API_KEY$OTHER_SECRET" ] || exit 5
${auth === 'local' ? '[ -L "$CODEX_HOME/auth.json" ] && [ -z "$CODEX_API_KEY" ]' : '[ ! -e "$CODEX_HOME/auth.json" ] && [ "$CODEX_API_KEY" = synthetic-value ]'} || exit 6
cat >/dev/null
printf '{"summary":"ok"}'`,
      { OTHER_SECRET: randomUUID(), ...(auth === 'env' && { RELAY_API_KEY: 'synthetic-value' }) },
    )
    const task = { ...input, chat: 'test', isolation: 'trusted-host' as const }
    await expect(executeLocal(task, AbortSignal.timeout(5000), opts)).resolves.toBe('ok')
    expect(await readFile(config, 'utf8')).toBe(text)
    expect(await readdir(join(input.root, 'runs'))).toEqual([])
    await writeFile(config, text.replace('private.invalid', 'changed.invalid'))
    await expect(executeLocal(task, AbortSignal.timeout(5000), opts)).rejects.toThrow('PROFILE_CHANGED')
  },
)

it('AC-RUN-07 transports native options and only selected credentials, then rejects a header echoed in output', async () => {
  const dir = join(home, '.codex')
  await mkdir(dir, { mode: 0o700 })
  const text = `model_provider="relay"
[model_providers.relay]
name="Relay"
base_url="https://private.invalid/v1"
experimental_bearer_token="synthetic-inline-value"
http_headers={"X-Direct"="synthetic-static-value"}
env_http_headers={"X-Private"="TEAM_HEADER"}
query_params={region="west"}
[model_providers.relay.future_option]
retry=true
[model_providers.other]
name="Unselected"
[mcp_servers.untrusted]
command="other-tool"`
  await writeFile(join(dir, 'config.toml'), text, { mode: 0o600 })
  await writeFile(join(dir, 'auth.json'), randomUUID(), { mode: 0o600 })
  const { input, opts } = await fixture(
    'codex',
    `
config="$CODEX_HOME/config.toml"
[ ! -e "$CODEX_HOME/auth.json" ] && [ -z "$TEAM_HEADER$UNRELATED" ] || exit 1
if grep -Eq 'synthetic-|mcp_servers|Unselected|other-tool' "$config"; then exit 2;fi
grep -q 'future_option' "$config" && grep -q 'west' "$config" || exit 3
for value in synthetic-inline-value synthetic-static-value synthetic-header-value; do env | grep -q "=$value$" || exit 4; done
if grep -q 'echo-header';then printf '{"summary":"synthetic-header-value"}';else printf '{"summary":"ok"}';fi`,
    { TEAM_HEADER: 'synthetic-header-value', CODEX_API_KEY: 'ambient-not-selected', UNRELATED: randomUUID() },
  )
  const task = { ...input, chat: 'check', isolation: 'trusted-host' as const }
  await expect(executeLocal(task, AbortSignal.timeout(5000), opts)).resolves.toBe('ok')
  await expect(executeLocal({ ...task, chat: 'echo-header' }, AbortSignal.timeout(5000), opts)).rejects.toThrow(
    'UNSAFE_RESULT',
  )
  expect(await readdir(join(input.root, 'runs'))).toEqual([])
  expect(await readFile(join(dir, 'config.toml'), 'utf8')).toBe(text)
})

it('AC-RUN-08 accepts a bare OK only for the fixed diagnostic, never for a normal chat', async () => {
  const { input, opts } = await fixture('codex', `cat >/dev/null; echo OK`, { CODEX_API_KEY: randomUUID() })
  const task = { ...input, chat: 'Reply with exactly OK.' }
  await expect(executeLocal({ ...task, test: true }, AbortSignal.timeout(5000), opts)).resolves.toBe('OK')
  await expect(executeLocal(task, AbortSignal.timeout(5000), opts)).rejects.toThrow('UNSAFE_RESULT')
})

it.each(['OK with details', '{"summary":"not OK"}'])(
  'AC-RUN-08 rejects a mismatched diagnostic reply %s',
  async (reply) => {
    const { input, opts } = await fixture('codex', `cat >/dev/null; echo '${reply}'`, { CODEX_API_KEY: randomUUID() })
    await expect(executeLocal({ ...input, chat: 'test', test: true }, AbortSignal.timeout(5000), opts)).rejects.toThrow(
      'UNSAFE_RESULT',
    )
  },
)

if (process.platform === 'darwin') {
  it('AC-RUN-08 Codex can resolve macOS TLS services but cannot read files outside the run', async () => {
    const outside = join(home, 'outside')
    await writeFile(outside, 'private')
    const { input, opts } = await fixture('codex', 'exit 1', { CODEX_API_KEY: randomUUID() })
    execFileSync('/usr/bin/cc', ['-x', 'c', '-', '-o', join(bin, 'codex')], {
      input: `
#include <mach/mach.h>
#include <servers/bootstrap.h>
#include <stdio.h>
#include <string.h>
int main(int argc, char **argv) {
  if (argc > 1 && !strcmp(argv[1], "--version")) { puts("1.2.3"); return 0; }
  mach_port_t port;
  if (bootstrap_look_up(bootstrap_port, "com.apple.trustd.agent", &port) ||
      bootstrap_look_up(bootstrap_port, "com.apple.SecurityServer", &port)) return 1;
  if (fopen(${JSON.stringify(outside)}, "r")) return 2;
  while (getchar() != EOF) {}
  puts("OK");
}`,
    })
    const [profile] = await scanProfiles(opts)
    const task = { ...input, fingerprint: profile!.fingerprint, chat: 'test', test: true }
    await expect(executeLocal(task, AbortSignal.timeout(5000), opts)).resolves.toBe('OK')
  })
}

it('AC-RUN-08 distinguishes an engine waiting for the network without returning stderr', async () => {
  const { input, opts } = await fixture(
    'codex',
    `cat >/dev/null; echo 'ERROR: Reconnecting... waiting for network' >&2; echo "$CODEX_API_KEY" >&2; exit 1`,
    { CODEX_API_KEY: randomUUID() },
  )
  const task = { ...input, chat: 'test', test: true, isolation: 'trusted-host' as const }
  await expect(executeLocal(task, AbortSignal.timeout(5000), opts)).rejects.toEqual(Error('MODEL_NETWORK'))
})

it('rejects unsolicited issue content on an older lease without exposing the response', async () => {
  const { input, opts } = await fixture('codex', `cat >/dev/null; echo '{"summary":"ok","content":{"blocks":[]}}'`, {
    CODEX_API_KEY: randomUUID(),
  })
  await expect(
    executeLocal({ ...input, issue, isolation: 'trusted-host' }, AbortSignal.timeout(3000), opts),
  ).rejects.toEqual(Error('VISUAL_NOT_ENABLED'))
})

it('AC-VIS-11/13 exposes the scoped skill only for eligible chat and issues and carries ordered content', async () => {
  const content = {
    blocks: [
      { type: 'text', text: 'intro' },
      { type: 'visual', summary: '3 open', source: 'root = Metric("Open", 3)' },
    ],
  }
  const { input, opts } = await fixture(
    'codex',
    `
skill="$HOME/.agents/skills/koi-visualize/SKILL.md"
if grep -q 'koi-visualize v1'; then
  [ -f "$skill" ] && [ ! -w "$skill" ] && [ ! -e .agents ] || exit 1
  grep -q BarChart "$skill" || exit 2
  grep -q FollowUp "$skill" && exit 3
  printf '%s' '${JSON.stringify({ summary: '3 open', content })}'
else
  [ ! -e "$skill" ] || exit 4
  printf '{"summary":"plain"}'
fi`,
    { CODEX_API_KEY: randomUUID() },
  )
  const task = { ...input, chat: 'Show a chart', isolation: 'trusted-host' as const }
  const results: unknown[] = []
  const visual = { disabled: ['FollowUp'], onContent: (value: unknown) => results.push(value) }
  await expect(executeLocal(task, AbortSignal.timeout(3000), opts, visual)).resolves.toBe('3 open')
  await expect(executeLocal({ ...task, chat: '只用一句话' }, AbortSignal.timeout(3000), opts, visual)).resolves.toBe(
    'plain',
  )
  await expect(executeLocal(task, AbortSignal.timeout(3000), opts)).resolves.toBe('plain')
  const work = {
    ...input,
    issue: { ...issue, description: '使用 koi-visualize 生成图表' },
    isolation: 'trusted-host' as const,
  }
  await expect(executeLocal(work, AbortSignal.timeout(3000), opts, visual)).resolves.toBe('3 open')
  await expect(
    executeLocal({ ...work, issue: { ...issue, description: '仅文字' } }, AbortSignal.timeout(3000), opts, visual),
  ).resolves.toBe('plain')
  expect(results).toEqual([content, content])
})

it('AC-VIS-14 rejects credentials nested in datasets before transporting a result', async () => {
  const { input, opts } = await fixture(
    'claude',
    `cat >/dev/null
printf '{"summary":"ok","content":{"blocks":[],"datasets":{"data":[{"value":"%s"}]}}}' "$ANTHROPIC_API_KEY"`,
    { ANTHROPIC_API_KEY: randomUUID() },
  )
  const results: unknown[] = []
  await expect(
    executeLocal({ ...input, chat: 'chart', isolation: 'trusted-host' }, AbortSignal.timeout(3000), opts, {
      disabled: [],
      onContent: (value) => results.push(value),
    }),
  ).rejects.toThrow('UNSAFE_RESULT')
  expect(results).toEqual([])
})
