import { randomUUID } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { type LocalSource, resolveProfile, scanProfiles } from './discovery.ts'

let home: string, bin: string
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'koi-discovery-'))
  bin = join(home, 'bin')
  await mkdir(bin, { mode: 0o700 })
})
afterEach(() => rm(home, { recursive: true, force: true }))
async function install(name: string) {
  await writeFile(
    join(bin, name),
    `#!/bin/sh
[ -z "$CODEX_API_KEY$GEMINI_API_KEY$ANTHROPIC_API_KEY$OPENAI_API_KEY$DEVICE_TOKEN" ] || exit 2
echo "$*" >> '${home}/calls'
case "$*" in
--version) echo '${name} version 1.2.3' ;;
'login status') [ -L "$CODEX_HOME/auth.json" ] ;;
'auth status') [ -L "$CLAUDE_CONFIG_DIR/.credentials.json" ] && echo '{"loggedIn":true}' ;;
*) exit 7 ;;
esac`,
    { mode: 0o700 },
  )
}
const opts = () => ({ home, directories: [bin], env: { DEVICE_TOKEN: randomUUID() } })

async function macInstall(file: string, target: string, platform = 'darwin') {
  vi.stubGlobal('process', { ...process, platform })
  const directory = { uid: 0, gid: 80, mode: 0o755 }
  const linkDir = { ...directory, mode: 0o775 }
  const binary = { uid: 0, gid: 80, mode: 0o755 }
  const probes: string[][] = []
  vi.doMock('node:fs/promises', async (original) => ({
    ...(await original<typeof import('node:fs/promises')>()),
    async realpath(path: string) {
      if (path === file || path === target) return target
      throw Error('ENOENT')
    },
    async lstat(path: string) {
      if (path !== target && !file.startsWith(`${path}/`) && !target.startsWith(`${path}/`)) throw Error('ENOENT')
      return {
        ...(path === target ? binary : path === dirname(file) && file !== target ? linkDir : directory),
        isDirectory: () => path !== target,
        isFile: () => path === target,
        isSymbolicLink: () => false,
      }
    },
    async access(path: string) {
      if (path !== target || !(binary.mode & 0o111)) throw Error('EACCES')
    },
  }))
  vi.doMock('node:child_process', () => ({
    execFile(path: string, args: string[], _: unknown, done: (error: null, result: { stdout: string }) => void) {
      probes.push([path, ...args])
      done(null, { stdout: 'codex 1.2.3' })
    },
  }))
  vi.resetModules()
  const { scanProfiles, resolveProfile } = await import('./discovery.ts')
  const options = { env: { CODEX_API_KEY: randomUUID() } }
  return { scanProfiles, resolveProfile, linkDir, directory, binary, probes, options }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.doUnmock('node:fs/promises')
  vi.doUnmock('node:child_process')
})

it.each(['/opt/homebrew', '/usr/local'])('AC-RUN-05/06 rechecks the %s npm Codex link at resolve', async (prefix) => {
  const file = `${prefix}/bin/codex`
  const target = `${prefix}/lib/node_modules/@openai/codex/bin/codex.js`
  const mac = await macInstall(file, target)
  const options = { ...mac.options, directories: [dirname(file)] }
  const [profile] = await mac.scanProfiles(options)
  expect(profile).toMatchObject({ key: 'codex-default', status: 'ready', version: '1.2.3' })
  const selection = { ...profile!, profile: 'codex-default' }
  expect((await mac.resolveProfile(selection, options)).binary).toBe(target)
  mac.linkDir.gid = 20
  await expect(mac.resolveProfile(selection, options)).rejects.toThrow('PROFILE_CHANGED')
  expect(mac.probes).toEqual([
    [target, '--version'],
    [target, '--version'],
  ])
})

it.each([
  ['/opt/homebrew', '0.180.0/bin/codex'],
  ['/usr/local', '0.180.0/bin/codex'],
  ['/opt/homebrew', '0.123.0/codex-aarch64-apple-darwin'],
  ['/usr/local', '0.123.0/codex-x86_64-apple-darwin'],
])('AC-RUN-05 checks the %s Codex cask %s and rejects unsafe directories and binaries', async (prefix, release) => {
  const target = `${prefix}/Caskroom/codex/${release}`
  const mac = await macInstall(`${prefix}/bin/codex`, target)
  mac.directory.mode = 0o775
  const [profile] = await mac.scanProfiles(mac.options)
  expect(profile).toMatchObject({ key: 'codex-default', status: 'ready' })
  const selection = { ...profile!, profile: 'codex-default' }
  expect((await mac.resolveProfile(selection, mac.options)).binary).toBe(target)
  mac.directory.mode = 0o777
  expect(await mac.scanProfiles(mac.options)).toEqual([])
  mac.directory.mode = 0o775
  for (const mode of [0o775, 0o757, 0o644]) {
    mac.binary.mode = mode
    expect(await mac.scanProfiles(mac.options)).toEqual([])
  }
  expect(mac.probes).toEqual([
    [target, '--version'],
    [target, '--version'],
  ])
})

it.each([
  ['linux', '/opt/homebrew/bin/codex', '/opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js'],
  ['darwin', '/tmp/bin/codex', '/opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js'],
  ['darwin', '/opt/homebrew/bin/codex', '/usr/local/lib/node_modules/@openai/codex/bin/codex.js'],
  ['darwin', '/opt/homebrew/bin/codex', '/opt/homebrew/lib/node_modules/other/bin/codex.js'],
  ['darwin', '/opt/homebrew/bin/codex', '/opt/homebrew/Caskroom/codex/0.180.0/other/bin/codex'],
  ['darwin', '/opt/homebrew/bin/codex', '/opt/homebrew/Caskroom/codex/0.180.0/bin/codex.js'],
  ['darwin', '/usr/local/bin/codex', '/usr/local/Caskroom/other/1.2.3/codex-x86_64-apple-darwin'],
  ['darwin', '/usr/local/bin/codex', '/usr/local/Caskroom/codex/1.2.3/codex-x86_64-linux'],
  ['darwin', '/usr/local/bin/claude', '/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js'],
])('AC-RUN-05 rejects admin-writable %s link %s to %s', async (platform, file, target) => {
  const mac = await macInstall(file, target, platform)
  expect(await mac.scanProfiles({ ...mac.options, directories: [dirname(file)] })).toEqual([])
  expect(mac.probes).toEqual([])
})

it('AC-RUN-05 uses the bundled Codex CLI only in the default macOS search', async () => {
  const target = '/Applications/Codex.app/Contents/Resources/codex'
  const mac = await macInstall(target, target)
  expect(await mac.scanProfiles({ ...mac.options, directories: [] })).toEqual([])
  const [profile] = await mac.scanProfiles(mac.options)
  expect(profile).toMatchObject({ key: 'codex-default', status: 'ready' })
  const selection = { ...profile!, profile: 'codex-default' }
  expect((await mac.resolveProfile(selection, mac.options)).binary).toBe(target)
  mac.directory.mode = 0o775
  expect(await mac.scanProfiles(mac.options)).toEqual([])
  expect(mac.probes).toEqual([
    [target, '--version'],
    [target, '--version'],
  ])
})

it('AC-RUN-05 does not search the app bundle on Linux', async () => {
  const target = '/Applications/Codex.app/Contents/Resources/codex'
  const linux = await macInstall(target, target, 'linux')
  expect(await linux.scanProfiles(linux.options)).toEqual([])
  expect(linux.probes).toEqual([])
})

it('AC-RUN-05 probes only known, trusted executables without inference, credentials or profile paths', async () => {
  await install('other')
  await symlink(join(bin, 'other'), join(bin, 'codex'))
  await install('gemini')
  await chmod(join(bin, 'gemini'), 0o777)
  expect(await scanProfiles(opts())).toEqual([])
  await expect(readFile(join(home, 'calls'))).rejects.toMatchObject({ code: 'ENOENT' })
  await rm(join(bin, 'codex'))
  await chmod(join(bin, 'gemini'), 0o700)
  for (const name of ['codex', 'claude', 'opencode']) await install(name)
  const inventory = await scanProfiles(opts())
  expect(inventory.map((p) => [p.engine, p.status])).toEqual([
    ['codex', 'login'],
    ['claude', 'unknown'],
    ['gemini', 'unknown'],
    ['opencode', 'unknown'],
  ])
  expect(JSON.stringify(inventory)).not.toContain(home)
  expect(await readFile(join(home, 'calls'), 'utf8')).toBe('--version\n'.repeat(4))
})

it.each([
  ['codex', 'auth.json'],
  ['claude', '.credentials.json'],
])('AC-RUN-07 checks private %s status through a reference and rejects account replacement', async (name, file) => {
  await install(name)
  const dir = join(home, `.${name}`),
    secret = randomUUID()
  await mkdir(dir, { mode: 0o700 })
  await writeFile(join(dir, file), secret, { mode: 0o600 })
  const [p] = await scanProfiles(opts())
  expect(p).toMatchObject({ auth: 'local', status: 'ready', version: '1.2.3' })
  expect(JSON.stringify(p)).not.toContain(secret)
  expect(await readFile(join(dir, file), 'utf8')).toBe(secret)
  await rm(join(dir, file))
  await writeFile(join(dir, file), randomUUID(), { mode: 0o600 })
  await expect(resolveProfile({ ...p!, profile: p!.key }, opts())).rejects.toThrow('PROFILE_CHANGED')
  await chmod(join(dir, file), 0o644)
  expect((await scanProfiles(opts()))[0]).toMatchObject({ status: 'unsupported', reason: 'AUTH_ACCESS' })
})

it('AC-RUN-06/08 follows model changes but invalidates key, service, path, and uninstall changes', async () => {
  await install('codex')
  const source: LocalSource = {
    engine: 'codex',
    name: 'Team',
    key: 'team',
    binary: join(bin, 'codex'),
    auth: 'apiKey',
    keyEnv: 'TEAM_KEY',
    endpoint: 'https://example.invalid/v1',
    model: 'one',
  }
  const options = { ...opts(), extra: [source], env: { TEAM_KEY: randomUUID() } }
  const inventory = await scanProfiles(options)
  expect(inventory).toHaveLength(2)
  expect(JSON.stringify(inventory)).not.toContain(options.env.TEAM_KEY)
  expect(JSON.stringify(inventory)).not.toContain('example.invalid')
  const selection = { ...inventory[1]!, profile: 'team' }
  source.model = 'two'
  expect((await resolveProfile(selection, options)).metadata.model).toBe('two')
  for (const change of [{ endpoint: 'https://other.invalid' }, { binary: join(bin, 'missing') }]) {
    await expect(resolveProfile(selection, { ...options, extra: [{ ...source, ...change }] })).rejects.toThrow(
      'PROFILE_CHANGED',
    )
  }
  await expect(resolveProfile(selection, { ...options, env: { TEAM_KEY: randomUUID() } })).rejects.toThrow(
    'PROFILE_CHANGED',
  )
  await rm(source.binary)
  expect(await scanProfiles(options)).toEqual([])
})

it('AC-RUN-06 distinguishes a login and a key, and requires reapproval for a replaced executable of the same version', async () => {
  await install('codex')
  await mkdir(join(home, '.codex'), { mode: 0o700 })
  await writeFile(join(home, '.codex/auth.json'), randomUUID(), { mode: 0o600 })
  const options = { ...opts(), env: { CODEX_API_KEY: randomUUID() } }
  const profiles = await scanProfiles(options)
  expect(profiles.map((p) => [p.key, p.auth])).toEqual([
    ['codex-local', 'local'],
    ['codex-default', 'apiKey'],
  ])
  const selected = { ...profiles[0]!, profile: 'codex-local' }
  await resolveProfile(selected, options)
  await rm(join(bin, 'codex'))
  await install('codex')
  await expect(resolveProfile(selected, options)).rejects.toThrow('PROFILE_CHANGED')
})

it('AC-RUN-05/06 scopes Codex settings to the active configuration and rechecks provider changes', async () => {
  await install('codex')
  const dir = join(home, '.codex')
  await mkdir(dir, { mode: 0o700 })
  const config = join(dir, 'config.toml')
  await writeFile(
    config,
    `model_provider = "openai" # built-in
model = "default-model"
[profiles.work]
model_provider = "private-provider"
model = "private-model"
openai_base_url = "https://example.invalid"
`,
    { mode: 0o600 },
  )
  const [unpaired] = await scanProfiles(opts())
  expect(unpaired).toMatchObject({ status: 'login', model: 'default-model' })
  expect(JSON.stringify(unpaired)).not.toContain('private')
  await writeFile(join(dir, 'auth.json'), randomUUID(), { mode: 0o600 })
  const [ready] = await scanProfiles(opts())
  expect(ready).toMatchObject({ status: 'ready', model: 'default-model' })
  await writeFile(config, `"model_provider" = "private-provider"`)
  await expect(resolveProfile({ ...ready!, profile: 'codex-default' }, opts())).rejects.toThrow('PROFILE_CHANGED')
})

it.each([
  ['model_provider="hidden"', 'CUSTOM_PROVIDER'],
  ['"openai_base_url"="https://hidden.invalid"', 'CUSTOM_ENDPOINT'],
  ['profile="hidden"', 'NAMED_PROFILE'],
  ['model="hidden model"', 'MODEL_INVALID'],
  ['model="hidden', 'CONFIG_INVALID'],
  ['[model_providers.openai]\nbase_url="https://hidden.invalid"', 'CUSTOM_PROVIDER'],
])('AC-RUN-05 reports only a fixed reason for %s', async (text, reason) => {
  await install('codex')
  const dir = join(home, '.codex')
  await mkdir(dir, { mode: 0o700 })
  await writeFile(join(dir, 'config.toml'), text, { mode: 0o600 })
  const [p] = await scanProfiles(opts())
  expect(p).toMatchObject({ status: 'unsupported', reason })
  expect(JSON.stringify(p)).not.toContain('hidden')
  expect(await readFile(join(home, 'calls'), 'utf8')).toBe('--version\n')
})

it('AC-RUN-05 separates unsafe config, local endpoint and version check failures', async () => {
  await install('codex')
  const dir = join(home, '.codex')
  await mkdir(dir, { mode: 0o700 })
  await chmod(dir, 0o777)
  expect((await scanProfiles(opts()))[0]?.reason).toBe('CONFIG_ACCESS')
  await chmod(dir, 0o700)
  const [endpoint] = await scanProfiles({ ...opts(), env: { OPENAI_BASE_URL: 'https://private.invalid' } })
  expect(endpoint).toMatchObject({ status: 'unsupported', reason: 'CUSTOM_ENDPOINT' })
  expect(JSON.stringify(endpoint)).not.toContain('private.invalid')
  await writeFile(join(bin, 'codex'), '#!/bin/sh\necho unknown\n')
  expect((await scanProfiles(opts()))[0]?.reason).toBe('VERSION_CHECK')
})

const relay = (auth: string, url = 'https://relay.example.invalid/v1') => `model_provider = "relay"
model = "selected"
[model_providers.relay]
name = "Private gateway"
base_url = "${url}"
wire_api = "responses"
${auth}`

it('AC-RUN-05/06 accepts the active Responses provider, hides its settings and revokes approval on route change', async () => {
  await install('codex')
  const dir = join(home, '.codex')
  await mkdir(dir, { mode: 0o700 })
  const config = join(dir, 'config.toml')
  const original = relay('requires_openai_auth = true')
  await writeFile(config, original, { mode: 0o600 })
  expect((await scanProfiles(opts()))[0]?.status).toBe('login')
  await writeFile(join(dir, 'auth.json'), randomUUID(), { mode: 0o600 })
  const [p] = await scanProfiles(opts())
  expect(p).toMatchObject({ status: 'ready', auth: 'local', model: 'selected' })
  expect(JSON.stringify(p)).not.toMatch(/gateway|relay|https:/)
  const selected = { ...p!, profile: p!.key }
  await writeFile(config, original.replace('selected', 'new-model'))
  expect((await resolveProfile(selected, opts())).metadata.model).toBe('new-model')
  for (const changed of [
    original.replace('v1', 'v2'),
    original.replaceAll('relay', 'other'),
    relay('env_key="RELAY_API_KEY"'),
  ]) {
    await writeFile(config, changed)
    await expect(resolveProfile(selected, { ...opts(), env: { RELAY_API_KEY: randomUUID() } })).rejects.toThrow(
      'PROFILE_CHANGED',
    )
  }
})

it('AC-RUN-07 uses only the provider key, never a fallback login or a different API key', async () => {
  await install('codex')
  const dir = join(home, '.codex')
  await mkdir(dir, { mode: 0o700 })
  await writeFile(join(dir, 'auth.json'), randomUUID(), { mode: 0o600 })
  await writeFile(join(dir, 'config.toml'), relay('env_key="RELAY_API_KEY"'), { mode: 0o600 })
  const options = { ...opts(), env: { CODEX_API_KEY: randomUUID() } }
  expect(await scanProfiles(options)).toMatchObject([{ auth: 'apiKey', status: 'login' }])
  const value = randomUUID()
  const profiles = await scanProfiles({ ...options, env: { ...options.env, RELAY_API_KEY: value } })
  expect(profiles).toMatchObject([{ key: 'codex-default', auth: 'apiKey', status: 'ready' }])
  expect(JSON.stringify(profiles)).not.toContain(value)
  expect(JSON.stringify(profiles)).not.toContain('RELAY_API_KEY')
  expect(await readFile(join(home, 'calls'), 'utf8')).not.toContain('login status')
})

it.each([
  [relay('requires_openai_auth=true', 'http://remote.invalid/v1'), 'CUSTOM_ENDPOINT'],
  [relay('requires_openai_auth=true', 'https://user:pw@remote.invalid/v1'), 'CUSTOM_ENDPOINT'],
  [relay('requires_openai_auth=true', 'https://remote.invalid/v1?secret=yes'), 'CUSTOM_ENDPOINT'],
  [relay('requires_openai_auth=true', 'http://127.0.0.1.evil.invalid:1234/v1'), 'CUSTOM_ENDPOINT'],
  [relay('env_key="DEVICE_TOKEN"'), 'PROVIDER_AUTH'],
])('AC-RUN-05 refuses ambiguous or unsafe provider %# before login', async (config, reason) => {
  await install('codex')
  const dir = join(home, '.codex')
  await mkdir(dir, { mode: 0o700 })
  await writeFile(join(dir, 'auth.json'), randomUUID(), { mode: 0o600 })
  await writeFile(join(dir, 'config.toml'), config, { mode: 0o600 })
  const [p] = await scanProfiles(opts())
  expect(p).toMatchObject({ status: 'unsupported', reason })
  expect(JSON.stringify(p)).not.toMatch(/hidden|relay|remote|DEVICE_TOKEN/)
  expect(await readFile(join(home, 'calls'), 'utf8')).toBe('--version\n')
})

it.each([
  'requires_openai_auth=true\nquery_params={region="private"}',
  'requires_openai_auth=true\nhttp_headers={"X-Custom"="private"}',
  'requires_openai_auth=true\nexperimental_bearer_token="private"',
  'requires_openai_auth=true\nenv_key="RELAY_API_KEY"',
  'requires_openai_auth=false',
  'auth={command="private",args=["hidden"]}',
  'future_option={nested=["private"]}',
])('AC-RUN-05 lets Codex interpret provider options after approval, case %#', async (settings) => {
  await install('codex')
  const dir = join(home, '.codex')
  await mkdir(dir, { mode: 0o700 })
  await writeFile(join(dir, 'auth.json'), randomUUID(), { mode: 0o600 })
  await writeFile(join(dir, 'config.toml'), relay(settings), { mode: 0o600 })
  const [p] = await scanProfiles({ ...opts(), env: { RELAY_API_KEY: randomUUID() } })
  expect(p).toMatchObject({ status: 'ready', model: 'selected' })
  expect(JSON.stringify(p)).not.toMatch(/hidden|relay|private|future_option|RELAY_API_KEY/i)
})

it('AC-RUN-06/07 binds the selected provider and referenced headers without loading it during discovery', async () => {
  await install('codex')
  const dir = join(home, '.codex')
  await mkdir(dir, { mode: 0o700 })
  const config = join(dir, 'config.toml')
  const secret = randomUUID()
  const optsWithKey = { ...opts(), env: { ROUTE_HEADER: secret } }
  const original = relay('env_http_headers={"X-Private"="ROUTE_HEADER"}\nfuture_option="first"')
  await writeFile(config, original, { mode: 0o600 })
  const [p] = await scanProfiles(optsWithKey)
  expect(p?.status).toBe('ready')
  expect(JSON.stringify(p)).not.toContain(secret)
  const selected = { ...p!, profile: p!.key }
  await expect(resolveProfile(selected, { ...opts(), env: { ROUTE_HEADER: randomUUID() } })).rejects.toThrow(
    'PROFILE_CHANGED',
  )
  await writeFile(config, original.replace('first', 'second'))
  await expect(resolveProfile(selected, optsWithKey)).rejects.toThrow('PROFILE_CHANGED')
  expect(await readFile(join(home, 'calls'), 'utf8')).toBe('--version\n'.repeat(3))
})
