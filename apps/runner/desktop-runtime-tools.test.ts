import { randomUUID } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { runProcess } from './adapters.ts'
import type { Accounts } from './desktop-accounts.ts'
import { answer, discover, validate } from './desktop-runtime-tools.ts'
import { scanProfiles } from './discovery.ts'

vi.mock('./engine-sandbox.ts', () => ({ sandbox: (binary: string, args: string[]) => ({ binary, args }) }))
vi.mock('./adapters.ts', () => ({ runProcess: vi.fn() }))
it('inherits the selected local Codex provider without probing or requiring a Desktop key', async ({
  onTestFinished,
}) => {
  const root = await mkdtemp('/tmp/koi-inherit-')
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })
  vi.stubEnv('HOME', root)
  for (const k of ['CODEX_HOME', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_MODEL'])
    vi.stubEnv(k, undefined)
  const dir = join(root, '.codex'),
    file = join(dir, 'config.toml')
  await mkdir(dir)
  await writeFile(join(root, 'codex'), '#!/bin/sh\necho invoked >> "' + root + '/probe"\necho 1.2.3\n', { mode: 0o700 })
  const config =
    'model="synthetic"\nmodel_provider="fixture"\n[model_providers.fixture]\nname="fixture"\nbase_url="https://synthetic.invalid/v1"\n[model_providers.fixture.http_headers]\nX-Test="dummy-private"\n[projects.private]\n'

  const scan = async () => (await discover({ list: () => [] } as unknown as Accounts, [root]))[0]!
  expect((await scan()).profile.status).toBe('login')
  await writeFile(file, config, { mode: 0o600 })
  const tool = await scan()
  expect(tool.profile).toMatchObject({ status: 'ready', model: 'synthetic', auth: 'local' })
  expect(JSON.stringify(tool)).not.toMatch(/dummy-private|synthetic.invalid/)
  await expect(readFile(join(root, 'probe'))).rejects.toMatchObject({ code: 'ENOENT' })
  const [legacy] = await scanProfiles({ directories: [root], env: { HOME: root } })
  expect(legacy).toMatchObject({ status: 'ready', model: tool.profile.model, auth: tool.profile.auth })
  vi.mocked(runProcess).mockImplementationOnce(async ({ env, args }) => {
    expect(args).toContain('synthetic')
    expect(env.KOI_PROVIDER_HEADER_0).toBe('dummy-private')
    const generated = await readFile(join(env.CODEX_HOME!, 'config.toml'), 'utf8')
    expect(generated).toContain('synthetic.invalid')
    expect(generated).not.toMatch(/dummy-private|projects/)
    return 'OK'
  })
  await answer(
    tool,
    {
      root,
      mode: 'scratch',
      runId: randomUUID(),
      botId: randomUUID(),
      agentId: randomUUID(),
      profile: tool.profile.key,
      fingerprint: tool.profile.fingerprint,
      engine: 'codex',
      model: 'local',
      chat: 'synthetic',
      test: true,
    },
    new AbortController().signal,
    () => true,
    () => {},
  )
  expect(runProcess).toHaveBeenCalledOnce()
  await writeFile(file, config.replace('synthetic', 'different'))
  await expect(validate(tool)).rejects.toThrow('PROFILE_CHANGED')
  await chmod(file, 0o666)
  expect((await scan()).profile.status).toBe('unsupported')
  await chmod(file, 0o600)
  await writeFile(file, config.replace('dummy-private', 'changed'))
  await expect(validate(tool)).rejects.toThrow('PROFILE_CHANGED')
  await writeFile(file, config.replace('[model_providers.fixture.http_headers]', '[model_providers.fixture.auth]'))
  expect((await scan()).profile.status).toBe('unsupported')
})

it('AC-VIS-11/13 returns OpenUI content for an enabled desktop issue but not text-only work', async ({
  onTestFinished,
}) => {
  const root = await mkdtemp('/tmp/koi-report-')
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })
  vi.stubEnv('HOME', root)
  vi.stubEnv('CODEX_HOME', undefined)
  vi.stubEnv('OPENAI_BASE_URL', undefined)
  vi.stubEnv('CODEX_API_KEY', randomUUID())
  const content = { blocks: [{ type: 'visual', summary: '18 done', source: 'root = Metric("Done", 18)' }] }
  await writeFile(
    join(root, 'codex'),
    `#!/bin/sh
if grep -q 'koi-visualize' && test -f "$HOME/.agents/skills/koi-visualize/SKILL.md"; then
  printf '%s' '${JSON.stringify({ summary: '18 done', content })}'
else
  printf '%s' '{"summary":"18 done"}'
fi`,
    { mode: 0o700 },
  )
  const [tool] = await discover({ list: () => [] } as unknown as Accounts, [root])
  const actual = await vi.importActual<typeof import('./adapters.ts')>('./adapters.ts')
  const received: unknown[] = []
  const visual = { disabled: [], onContent: (value: unknown) => received.push(value) }
  for (const [description, enabled] of [
    ['仅文字', true],
    ['OpenUI', false],
    ['使用 OpenUI 生成迭代报告', true],
  ] as const) {
    vi.mocked(runProcess).mockImplementationOnce(actual.runProcess)
    const task = {
      root,
      mode: 'scratch' as const,
      runId: randomUUID(),
      botId: randomUUID(),
      agentId: randomUUID(),
      profile: tool!.profile.key,
      fingerprint: tool!.profile.fingerprint,
      engine: 'codex',
      model: 'local',
      issue: { key: 'TEST-2', title: '迭代报告', description, criteria: [] },
      visual: enabled ? visual : undefined,
    }
    expect(
      await answer(
        tool!,
        task,
        AbortSignal.timeout(3000),
        () => true,
        () => {},
      ),
    ).toBe('18 done')
    expect(received).toEqual(enabled && description !== '仅文字' ? [content] : [])
  }
})
