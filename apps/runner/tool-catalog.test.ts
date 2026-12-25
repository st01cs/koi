import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { revalidateTool, scanTools, withToolConfiguration } from './tool-catalog.ts'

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
