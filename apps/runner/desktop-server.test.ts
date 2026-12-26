import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { request } from '../../packages/runner-client/index.ts'
import { serve } from './desktop-server.ts'

it('keeps one owner, refuses incompatible mutations and protects non-socket files', async () => {
  const root = await mkdtemp('/tmp/koi-ipc-')
  const path = join(root, 'control.sock')
  let paused = false
  const start = () =>
    serve(
      root,
      () => async (command) => {
        if (command === 'pause') paused = true
        return { paused, pid: process.pid }
      },
      async () => 'cli',
    )
  try {
    const stop = await start()
    try {
      await expect(start()).rejects.toThrow()
      const id = randomUUID()
      const socket = createConnection(path, () =>
        socket.write(JSON.stringify({ version: 99, command: 'pause', id }) + '\n'),
      )
      let data = ''
      for await (const chunk of socket) data += chunk
      expect(JSON.parse(data)).toEqual({ version: 1, id, error: 'VERSION' })
      expect((await request(path, 'status')).paused).toBe(false)
      expect((await request(path, 'pause')).paused).toBe(true)
    } finally {
      await stop()
    }
    await writeFile(path, 'protected')
    await expect(start()).rejects.toThrow('UNSAFE_SOCKET')
    expect(await readFile(path, 'utf8')).toBe('protected')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
it('rejects unknown peers, restricted CLI requests and replays before running the handler', async () => {
  const root = await mkdtemp('/tmp/koi-ipc-')
  let role: 'gui' | 'cli' | 'denied' = 'denied'
  let count = 0
  const stop = await serve(
    root,
    () => async (_command, input) => ({ pid: ++count, paused: false, data: input }),
    async () => role,
  )
  try {
    const path = join(root, 'control.sock')
    await expect(request(path, 'pause')).rejects.toThrow('DENIED')
    role = 'cli'
    await expect(request(path, 'workspace')).rejects.toThrow('DENIED')
    role = 'gui'
    const id = randomUUID()
    async function send() {
      const socket = createConnection(path, () =>
        socket.write(JSON.stringify({ version: 1, id, command: 'workspace', input: { action: 'inspect' } }) + '\n'),
      )
      let line = ''
      for await (const chunk of socket) line += chunk
      return JSON.parse(line)
    }
    expect((await send()).result.data).toEqual({ action: 'inspect' })
    expect((await send()).error).toBe('REPLAY')
    expect(count).toBe(1)
  } finally {
    await stop()
    await rm(root, { recursive: true })
  }
})
