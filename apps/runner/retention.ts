import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { open, readdir, rmdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { type Local, LocalError, read, save } from './local.ts'
import { privatePath } from './shared.ts'

const receipt = z.strictObject({ success: z.boolean(), finished: z.iso.datetime() })
export async function record(root: string, runId: string, success: boolean) {
  await save(join(root, `${runId}.json`), { success, finished: new Date().toISOString() })
}
async function children(root: string) {
  return (await readdir(root, { withFileTypes: true }))
    .filter((e) => e.isDirectory() && z.uuid().safeParse(e.name).success)
    .map((e) => join(root, e.name))
}
async function* retained(local: Local) {
  for (const space of await children(local.home)) {
    await privatePath(space, true)
    for (const device of await children(space)) {
      await privatePath(device, true)
      const runs = join(device, 'runs')
      try {
        await privatePath(runs, true)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw error
      }
      for (const entry of await readdir(runs, { withFileTypes: true })) {
        const id = entry.name.slice(0, 36)
        if (!entry.isDirectory() || !z.uuid().safeParse(id).success || !/^-[a-zA-Z0-9]{6}$/.test(entry.name.slice(36)))
          continue
        const dir = join(runs, entry.name)
        await privatePath(dir, true)
        const result = await read(join(device, `${id}.json`), receipt)
        const ended = result ? Date.parse(result.finished) : (await stat(dir)).mtimeMs
        const expiresAt = new Date(ended + (result?.success ? 1 : 7) * 86400000).toISOString()
        const entries = await readdir(dir, { withFileTypes: true })
        const empty =
          entries.length === 0 ||
          (entries.length === 1 &&
            entries[0]!.isDirectory() &&
            entries[0]!.name === 'work' &&
            (await readdir(join(dir, 'work'))).length === 0)
        yield { id, dir, expiresAt, empty }
      }
    }
  }
}
export async function cleanup(local: Local, apply: boolean) {
  const items = []
  for await (const { id, dir, expiresAt, empty } of retained(local)) {
    const eligible = empty && Date.parse(expiresAt) <= Date.now()
    if (apply && eligible) {
      // Never recursively remove work. New or untracked files make rmdir fail closed.
      try {
        await rmdir(join(dir, 'work'))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      await rmdir(dir)
    }
    items.push({ id, expiresAt, empty, eligible, removed: apply && eligible })
  }
  return items
}
export async function exportRun(local: Local, id: string, to: string) {
  for await (const run of retained(local)) {
    if (run.id !== id) continue
    const names = (await readdir(run.dir)).filter((n) => ['work', 'base.git', 'changes.json'].includes(n))
    if (!names.length) throw new LocalError('No retained work to export.')
    const archive = await open(to, 'wx', 0o600)
    try {
      const child = spawn('/usr/bin/tar', ['-cf', '-', ...names], {
        cwd: run.dir,
        env: { PATH: '/usr/bin:/bin' },
        stdio: ['ignore', archive.fd, 'ignore'],
      })
      const [code] = await once(child, 'close')
      if (code !== 0) throw new LocalError('Export incomplete. Keep the original workspace.')
    } finally {
      await archive.close()
    }
    return { id, exported: true }
  }
  throw new LocalError('No retained work found.')
}
