import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createAccounts, linkId } from '../apps/runner/desktop-accounts.ts'
import { answer, discover } from '../apps/runner/desktop-runtime-tools.ts'
import { newSecretRef, openStore } from '../apps/runner/desktop-store.ts'
import { engines } from '../apps/runner/discovery.ts'
import { engine } from '../packages/operations/onboarding.ts'

assert.equal(process.platform, 'darwin')
const root = realpathSync(mkdtempSync('/tmp/koi-process-'))
const store = openStore(root)
try {
  const c = {
    deviceId: randomUUID(),
    baseUrl: 'https://synthetic.invalid',
    ownerId: randomUUID(),
    workspace: randomUUID(),
    purpose: 'personal' as const,
    alias: 'Synthetic',
    secretRef: newSecretRef(),
  }
  store.saveConnection(c)
  const vault = new Map<string, unknown>()
  const accounts = createAccounts(
    store,
    async () => true,
    async (op, key, value) => {
      if (op === 'get') return vault.get(key)
      if (op === 'delete') return vault.delete(key)
      return vault.set(key, value)
    },
  )
  for (const name of engine.options) {
    const token = randomUUID()
    const spec = engines[name]
    delete process.env[spec.endpoint]
    const fixedModel = name === 'opencode' ? 'openai/synthetic' : 'synthetic'
    await accounts.handle({ action: 'addAccount', engine: name, connection: linkId(c), name, token, fixedModel })
    writeFileSync(
      join(root, name),
      `#!/bin/sh
set -eu
[ "$${spec.key}" = "${token}" ]
[ -z "\${KOI_PRIVATE_CANARY:-}" ]
case " $* " in *" --model ${fixedModel} "*) ;; *) exit 5 ;; esac
cat >/dev/null
printf 'sensitive stderr' >&2
printf '{"summary":"synthetic-only"}'
`,
      { mode: 0o700 },
    )
  }
  process.env.KOI_PRIVATE_CANARY = randomUUID()
  const inventory = await discover(accounts, [root])
  for (const name of engine.options) {
    const tool = inventory.find((t) => t.account?.engine === name)
    assert(tool && tool.pin.path === join(root, name))
    const events: string[] = []
    const task = {
      runId: randomUUID(),
      agentId: randomUUID(),
      botId: randomUUID(),
      engine: name,
      root,
      profile: tool.profile.key,
      fingerprint: tool.profile.fingerprint,
      chat: 'synthetic only',
      mode: 'scratch' as const,
      model: 'local',
    }
    await assert.rejects(
      answer(
        tool,
        { ...task, model: 'other' },
        AbortSignal.timeout(8000),
        () => true,
        () => {},
      ),
      /MODEL_DENIED/,
    )
    const result = await answer(
      tool,
      task,
      AbortSignal.timeout(8000),
      () => true,
      (stream, n) => events.push(`${stream}:${n}`),
    )
    assert.equal(result, 'synthetic-only')
    assert(
      events.includes('spawn:0') &&
        events.includes('exit:0') &&
        events.includes('stderr:16') &&
        events.some((e) => e.startsWith('stdout:')),
    )
    console.log(
      name,
      'synthetic process, pinned path and model, rejected override, isolated account, activity:',
      events.join(' '),
    )
  }
} finally {
  store.close()
  rmSync(root, { recursive: true })
}
