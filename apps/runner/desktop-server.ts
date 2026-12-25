import { chmod, lstat, unlink } from 'node:fs/promises'
import { createServer, type Socket } from 'node:net'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { type Command, command, envelope, limit, reply, type Snapshot } from '../../packages/runner-contracts/index.ts'
import { privatePath } from './shared.ts'

type Handler = (method: Command) => Promise<Snapshot>
export async function serve(root: string, initialize: () => Handler) {
  let handle: Handler
  await privatePath(root, true)
  const path = join(root, 'control.sock')
  if (Buffer.byteLength(path) > 102) throw Error('PATH_TOO_LONG')
  const lock = new DatabaseSync(join(root, 'owner.sqlite'))
  const clients = new Set<Socket>()
  const server = createServer((socket) => {
    clients.add(socket)
    const timer = setTimeout(() => socket.destroy(), 5000)
    socket
      .on('error', () => socket.destroy())
      .on('close', () => {
        clearTimeout(timer)
        clients.delete(socket)
      })
    let line = ''
    socket.setEncoding('utf8').on('data', async (chunk) => {
      line += chunk
      if (Buffer.byteLength(line) > 2048) return socket.destroy()
      if (!line.includes('\n')) return
      socket.pause()
      try {
        const { id, version, command: raw } = envelope.parse(JSON.parse(line))
        const method = command.safeParse(raw)
        const send = (payload: object) => {
          const data = JSON.stringify(reply.parse({ id, version: 1, ...payload })) + '\n'
          if (Buffer.byteLength(data) > limit) throw Error()
          socket.end(data)
        }
        if (version !== 1) return send({ error: 'VERSION' })
        if (!method.success) return send({ error: 'COMMAND' })
        if (method.data === 'recover') {
          clearTimeout(timer)
          socket.setTimeout(30000, () => socket.destroy())
        }
        try {
          send({ result: await handle(method.data) })
        } catch {
          send({ error: 'FAILED' })
        }
      } catch {
        socket.destroy()
      }
    })
  })
  server.maxConnections = 32
  try {
    lock.exec('BEGIN EXCLUSIVE')
    handle = initialize()
    const stale = await lstat(path).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e
    })
    if (stale) {
      if (!stale.isSocket() || stale.uid !== process.getuid?.()) throw Error('UNSAFE_SOCKET')
      await unlink(path)
    }
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(path, resolve))
    await chmod(path, 0o600)
  } catch (error) {
    if (server.listening) server.close()
    lock.close()
    throw error
  }
  return async () => {
    for (const client of clients) client.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    lock.close()
  }
}
