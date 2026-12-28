import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  revalidateRuntime,
  revalidateTool,
  scanTools,
  searchDirectories,
  withToolConfiguration,
} from './tool-catalog.ts'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'koi-catalog-'))
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})
async function install(path: string) {
  await writeFile(path, `#!/bin/sh\ntouch "${root}/executed"\n`, { mode: 0o700 })
}

it.each(['codex', 'claude', 'gemini', 'opencode'])(
  'pins %s without running it or falling back to another install',
  async (name) => {
    const path = join(root, name)
    const alias = join(root, 'alias')
    const other = join(root, 'other')
    await mkdir(alias)
    await mkdir(other)
    await install(path)
    await install(join(other, name))
    const link = join(alias, name)
    await symlink(path, link)
    const tools = await scanTools(['.', alias, root, other])
    expect(tools.map((t) => t.path)).toEqual([link, join(other, name)])
    const pin = tools[0]!
    expect(await revalidateTool(pin)).toBe(await revalidateTool((await scanTools([path]))[0]!))
    await unlink(link)
    await expect(revalidateTool(pin)).rejects.toThrow('TOOL_CHANGED')
    await symlink(join(other, name), link)
    await expect(revalidateTool(pin)).rejects.toThrow('TOOL_CHANGED')
    await writeFile(join(other, name), 'different')
    await expect(revalidateTool(tools[1]!)).rejects.toThrow('TOOL_CHANGED')
    await expect(stat(join(root, 'executed'))).rejects.toMatchObject({ code: 'ENOENT' })
  },
)

it('rejects unsafe permissions, directories, missing and non-executable files', async () => {
  await mkdir(join(root, 'codex'))
  await writeFile(join(root, 'claude'), 'text', { mode: 0o600 })
  const path = join(root, 'gemini')
  await install(path)
  await chmod(path, 0o777)
  expect(await scanTools([root])).toEqual([])
  await chmod(path, 0o700)
  const [pin] = await scanTools([root])
  await chmod(root, 0o777)
  const use = vi.fn()
  await expect(withToolConfiguration(pin!, use)).rejects.toThrow('TOOL_CHANGED')
  expect(use).not.toHaveBeenCalled()
})

it('separates concurrent sessions and removes private homes after success or failure', async () => {
  await install(join(root, 'codex'))
  const [pin] = await scanTools([root])
  vi.stubEnv('OPENAI_API_KEY', 'synthetic')
  vi.stubEnv('NODE_OPTIONS', 'synthetic')
  const homes = new Set<string>()
  const ready = Promise.withResolvers<void>()
  await Promise.all(
    ['one', 'two'].map((marker) =>
      withToolConfiguration(pin!, async (_, env) => {
        const home = env.HOME!
        homes.add(home)
        expect(env.OPENAI_API_KEY).toBeUndefined()
        expect(env.NODE_OPTIONS).toBeUndefined()
        expect(env.CODEX_HOME).toBe(join(home, '.codex'))
        const file = join(home, 'session')
        await writeFile(file, marker)
        if (homes.size === 2) ready.resolve()
        await ready.promise
        expect(await readFile(file, 'utf8')).toBe(marker)
      }),
    ),
  )
  expect(homes.size).toBe(2)
  await expect(
    withToolConfiguration(pin!, async (_, env) => {
      homes.add(env.HOME!)
      throw Error('cancelled')
    }),
  ).rejects.toThrow('cancelled')
  for (const home of homes) await expect(stat(home)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('rejects a supported name linked to an unrelated executable', async () => {
  const target = join(root, 'unrelated')
  await install(target)
  await symlink(target, join(root, 'codex'))
  expect(await scanTools([root])).toEqual([])
})

it('finds manager installs outside PATH and accepts explicit files and directories', async () => {
  vi.stubEnv('HOME', root)
  vi.stubEnv('PATH', '.')
  for (const key of ['NVM_DIR', 'FNM_DIR', 'VOLTA_HOME', 'ASDF_DATA_DIR', 'MISE_DATA_DIR', 'XDG_DATA_HOME'])
    vi.stubEnv(key, undefined)
  const dirs = [
    '.nvm/versions/node/v22/bin',
    '.local/share/fnm/node-versions/v22/installation/bin',
    'Library/Application Support/fnm/node-versions/v24/installation/bin',
    '.volta/bin',
    '.local/share/mise/installs/node/22/bin',
    '.asdf/installs/nodejs/22/bin',
  ].map((dir) => join(root, dir))
  for (const dir of dirs) {
    await mkdir(dir, { recursive: true })
    await install(join(dir, 'codex'))
  }
  const locations = searchDirectories().filter((dir) => dir.startsWith(root))
  const tools = await scanTools(locations)
  expect(tools.map((t) => t.path).sort()).toEqual(dirs.map((dir) => join(dir, 'codex')).sort())
  expect(await scanTools(tools.map((t) => t.path))).toEqual(tools)
  expect(await revalidateRuntime(tools[0]!)).toBeUndefined()
  await expect(stat(join(root, 'executed'))).rejects.toMatchObject({ code: 'ENOENT' })
})

async function installNode(path: string) {
  const magic = process.platform === 'darwin' ? 'cffaedfe' : '7f454c46'
  await writeFile(path, Buffer.from(magic, 'hex'), { mode: 0o700 })
}

it('pins the sibling of the entry link, not PATH, and rejects runtime replacement', async () => {
  const path = join(root, 'codex')
  const target = join(root, 'lib', 'codex.js')
  const sibling = join(root, 'node')
  const other = join(root, 'lib', 'node')
  await mkdir(join(root, 'lib'))
  vi.stubEnv('PATH', join(root, 'lib'))
  await writeFile(target, '#!/usr/bin/env node\n', { mode: 0o700 })
  await symlink(target, path)
  await installNode(sibling)
  await installNode(other)
  const pin = (await scanTools([path]))[0]!
  expect(pin.runtime).toBe(sibling)
  expect(await revalidateRuntime(pin)).toBe(await realpath(sibling))
  expect(await revalidateTool(pin)).toBe(await realpath(target))
  const override = (await scanTools([root], new Map([[path, other]])))[0]!
  expect(override.fingerprint).not.toBe(pin.fingerprint)
  expect(await revalidateRuntime(override)).toBe(await realpath(other))
  await expect(
    revalidateRuntime({ ...pin, runtime: other, runtimeFingerprint: override.runtimeFingerprint! }),
  ).rejects.toThrow('TOOL_CHANGED')
  await writeFile(sibling, Buffer.concat([await readFile(sibling), Buffer.from('changed')]))
  await expect(revalidateTool(pin)).rejects.toThrow('TOOL_CHANGED')
  await expect(revalidateRuntime(pin)).rejects.toThrow('TOOL_CHANGED')
  expect((await scanTools([path]))[0]!.fingerprint).not.toBe(pin.fingerprint)
  await unlink(sibling)
  await expect(revalidateRuntime(pin)).rejects.toThrow('TOOL_CHANGED')
  await expect(stat(join(root, 'executed'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('respects absolute shebangs and never substitutes another Node for a bad explicit choice', async () => {
  const path = join(root, 'gemini')
  const node = join(root, 'bin', 'node')
  await mkdir(join(root, 'bin'))
  await install(join(root, 'node'))
  await writeFile(path, `#!${node}\n`, { mode: 0o700 })
  const missing = (await scanTools([path]))[0]!
  expect(missing.problem).toBe('missingRuntime')
  await installNode(node)
  await expect(revalidateRuntime(missing)).rejects.toThrow('TOOL_CHANGED')
  const pin = (await scanTools([path]))[0]!
  expect(await revalidateRuntime(pin)).toBe(await realpath(node))
  await chmod(node, 0o777)
  await expect(revalidateRuntime(pin)).rejects.toThrow('TOOL_CHANGED')
  await writeFile(path, '#!/usr/bin/env node\n')
  for (const [choice, problem] of [
    [node, 'missingRuntime'],
    ['./node', 'unsupportedRuntime'],
    [path, 'unsupportedRuntime'],
  ] as const) {
    const bad = (await scanTools([root], new Map([[path, choice]])))[0]!
    expect(bad.problem).toBe(problem)
    await expect(revalidateTool(bad)).rejects.toThrow('TOOL_CHANGED')
  }
  await writeFile(path, '#!/usr/bin/env -S node --require unexpected\n')
  expect((await scanTools([path]))[0]!.problem).toBe('unsupportedRuntime')
})

it('skips a shell impostor during automatic lookup but refuses it as an override', async () => {
  const path = join(root, 'codex')
  const sibling = join(root, 'node')
  await install(sibling)
  vi.stubEnv('PATH', root)
  await writeFile(path, '#!/usr/bin/env node\n', { mode: 0o700 })
  const pin = (await scanTools([root]))[0]!
  expect(pin.runtime).not.toBe(sibling)
  expect(await revalidateRuntime(pin)).toBe(await realpath(pin.runtime!))
  const explicit = (await scanTools([path], new Map([[path, sibling]])))[0]!
  expect(explicit.problem).toBe('unsupportedRuntime')
  await expect(stat(join(root, 'executed'))).rejects.toMatchObject({ code: 'ENOENT' })
})
