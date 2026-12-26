import { chmod, lstat, unlink } from 'node:fs/promises'
import { createServer, type Socket } from 'node:net'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { type Command, command, envelope, limit, reply, type Snapshot } from '../../packages/runner-contracts/index.ts'
import { privatePath } from './shared.ts'

type Peer = 'gui' | 'cli' | 'denied'
type Handler = (method: Command, input: unknown, peer: Peer) => Promise<Snapshot>
export async function serve(root: string, initialize: () => Handler, identify: (socket: Socket) => Promise<Peer>) {
  let handle: Handler
  await privatePath(root, true)
  const path = join(root, 'control.sock')
  if (Buffer.byteLength(path) > 102) throw Error('PATH_TOO_LONG')
  const lock = new DatabaseSync(join(root, 'owner.sqlite'))
  const clients = new Set<Socket>()
  const active = new Set<Promise<Snapshot>>()
  const seen = new Set<string>()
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
      if (Buffer.byteLength(line) > limit) return socket.destroy()
      if (!line.includes('\n')) return
      socket.pause()
      try {
        const { id, version, command: raw, input } = envelope.parse(JSON.parse(line))
        const method = command.safeParse(raw)
        const send = (payload: object) => {
          const data = JSON.stringify(reply.parse({ id, version: 1, ...payload })) + '\n'
          if (Buffer.byteLength(data) > limit) throw Error()
          socket.end(data)
        }
        const peer = await identify(socket)
        if (socket.destroyed) return
        if (peer === 'denied') return send({ error: 'DENIED' })
        if (version !== 1) return send({ error: 'VERSION' })
        if (!method.success) return send({ error: 'COMMAND' })
        if (
          peer !== 'gui' &&
          !['status', 'pause', 'resume', 'doctor', 'logs', 'emergency-stop', 'pair', 'drain', 'navigate'].includes(
            method.data,
          )
        )
          return send({ error: 'DENIED' })
        if (seen.has(id)) return send({ error: 'REPLAY' })
        seen.add(id)
        if (seen.size > 4096) seen.delete(seen.values().next().value!)
        if (
          ['recover', 'runtime', 'workspace', 'distribution', 'pair', 'resources', 'lifecycle'].includes(method.data)
        ) {
          clearTimeout(timer)
          socket.setTimeout(35000, () => socket.destroy())
        }
        try {
          const task = handle(method.data, input, peer)
          active.add(task)
          try {
            send({ result: await task })
          } finally {
            active.delete(task)
          }
        } catch (error) {
          const kind = error instanceof Error ? error.message : ''
          send({ error: ['MISSING', 'DENIED', 'BUSY'].includes(kind) ? kind : 'FAILED' })
        }
      } catch {
        socket.destroy()
      }
    })
  })
  server.maxConnections = 32
  try {
    lock.exec('BEGIN EXCLUSIVE')
    const stale = await lstat(path).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e
    })
    if (stale) {
      if (!stale.isSocket() || stale.uid !== process.getuid?.()) throw Error('UNSAFE_SOCKET')
      await unlink(path)
    }
    handle = initialize()
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(path, resolve))
    await chmod(path, 0o600)
  } catch (error) {
    if (server.listening) server.close()
    lock.close()
    throw error
  }
  return async (finish?: () => Promise<void>) => {
    for (const client of clients) client.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    try {
      await Promise.allSettled(active)
      await finish?.()
    } finally {
      lock.close()
    }
  }
}
