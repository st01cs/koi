import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { main, prepareRunner } from './index.ts'

it('checks the local profile before creating credentials or starting any binding', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'runner-auth-'))
  try {
    const file = join(dir, 'runner.json')
    const repository = join(dir, 'repo')
    const codexHome = join(dir, 'profile')
    await mkdir(repository)
    const local = {
      bindingId: randomUUID(),
      token: randomUUID(),
      repository,
      codexHome,
      adapter: 'codex',
      authMode: 'local',
      isolation: 'trusted-host',
    }
    const config = { baseUrl: 'http://127.0.0.1', workspace: randomUUID(), bindings: [local] }
    const reject = async (bindings: unknown[], reason: string) => {
      await writeFile(file, JSON.stringify({ ...config, bindings }), { mode: 0o600 })
      await expect(main(file, AbortSignal.abort())).rejects.toThrow(reason)
      expect(existsSync(`${file}.state`)).toBe(false)
    }
    await reject([local], 'ENOENT')
    await mkdir(codexHome)
    await chmod(codexHome, 0o775)
    await reject([local], 'UNSAFE_CODEX_HOME')
    await chmod(codexHome, 0o755)
    const link = join(dir, 'link')
    await symlink(codexHome, link)
    await reject([{ ...local, codexHome: link }], 'UNSAFE_CODEX_HOME')
    await reject([{ ...local, codexHome: `${link}/` }], 'UNSAFE_CODEX_HOME')
    const checkoutProfile = join(repository, '.codex')
    await mkdir(checkoutProfile)
    await reject([{ ...local, codexHome: checkoutProfile }], 'UNSAFE_CODEX_HOME')
    const server = {
      bindingId: randomUUID(),
      token: randomUUID(),
      repository,
      adapter: 'codex',
      modelKey: randomUUID(),
    }
    await reject([server, local], 'LOCAL_REQUIRES_SINGLE_BINDING')
    await expect(prepareRunner(config, `${file}.state`)).resolves.toBeTypeOf('function')
    expect(existsSync(`${file}.state`)).toBe(false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
