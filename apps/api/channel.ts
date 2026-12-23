import type { FastifyInstance } from 'fastify'
import websocket from '@fastify/websocket'
import { z } from 'zod'
import { product } from '../../packages/contracts/index.ts'
const envelope = z.object({
  token: z.string().min(20).max(256),
  workspace: z.uuid(),
  binding: z.uuid(),
  body: z.object({ credential: z.string().max(512), slots: z.int(), environment: z.array(z.string()) }),
})
export async function registerChannel(api: FastifyInstance) {
  await api.register(websocket, { options: { maxPayload: 16384 } })
  api.get(product.api + '/channel', { websocket: true }, (socket, request) => {
    if (request.headers.origin) {
      socket.close(1008)
      return
    }
    const timeout = setTimeout(() => socket.close(1001), 15000)
    let pending = false
    socket.on('close', () => clearTimeout(timeout))
    socket.on('message', async (raw: Buffer) => {
      if (pending) {
        socket.close(1008)
        return
      }
      pending = true
      timeout.refresh()
      try {
        const message = envelope.parse(JSON.parse(raw.toString()))
        const result = await api.inject({
          method: 'POST',
          url: `${product.api}/bindings/${message.binding}/poll`,
          headers: { authorization: 'Bearer ' + message.token, 'x-workspace-id': message.workspace },
          payload: message.body,
        })
        socket.send(JSON.stringify({ status: result.statusCode, result: result.json() }))
      } catch {
        socket.close(1008)
      } finally {
        pending = false
      }
    })
  })
}
