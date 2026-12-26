import { randomUUID } from 'node:crypto'
import { createConnection } from 'node:net'
import { type Command, limit, reply, type Snapshot } from '../runner-contracts/index.ts'
export function request(path: string, command: Command, input?: unknown): Promise<Snapshot> {
  const id = randomUUID()
  return new Promise((resolve, reject) => {
    const socket = createConnection(path, () => socket.write(`${JSON.stringify({ id, version: 1, command, input })}\n`))
    const timer = setTimeout(
      () => socket.destroy(Error('TIMEOUT')),
      ['pair', 'resources', 'workspace', 'runtime', 'distribution', 'recover', 'lifecycle'].includes(command)
        ? 35000
        : 6000,
    )
    let line = ''
    socket
      .setEncoding('utf8')
      .on('data', (chunk) => {
        line += chunk
        if (Buffer.byteLength(line) > limit) socket.destroy(Error('OVERSIZE'))
      })
      .on('error', (error) => reject(['TIMEOUT', 'OVERSIZE'].includes(error.message) ? error : Error('UNAVAILABLE')))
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
