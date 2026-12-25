import { randomUUID } from 'node:crypto'
import { createConnection } from 'node:net'
import { type Command, limit, reply, type Snapshot } from '../runner-contracts/index.ts'
export function request(path: string, command: Command): Promise<Snapshot> {
  const id = randomUUID()
  return new Promise((resolve, reject) => {
    const socket = createConnection(path, () => socket.write(`${JSON.stringify({ id, version: 1, command })}\n`))
    const timer = setTimeout(() => socket.destroy(Error('TIMEOUT')), 5000)
    let line = ''
    socket
      .setEncoding('utf8')
      .on('data', (chunk) => {
        line += chunk
        if (Buffer.byteLength(line) > limit) socket.destroy(Error('OVERSIZE'))
      })
      .on('error', () => reject(Error('UNAVAILABLE')))
      .on('close', () => {
        clearTimeout(timer)
        try {
          const response = reply.parse(JSON.parse(line))
          if (response.id !== id) throw Error()
          if ('error' in response) reject(Error(response.error))
          else resolve(response.result)
        } catch {
          reject(Error('INVALID_RESPONSE'))
        }
      })
  })
}
