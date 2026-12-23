import { ClientError, product, type Client } from '../../packages/sdk/index.ts'
export function connect(api: Client, binding: string, signal: AbortSignal) {
  let ws: WebSocket | undefined,
    nextTry = 0
  const close = () => {
    ws?.close()
    ws = undefined
  }
  signal.addEventListener('abort', close, { once: true })
  return async (body: { credential: string; slots: number; environment: string[] }) => {
    if (Date.now() >= nextTry) {
      try {
        const socket = ws ?? new WebSocket(api.baseUrl.replace(/^http/, 'ws') + product.api + '/channel')
        ws = socket
        return await new Promise<unknown>((resolve, reject) => {
          const fail = () => {
            cleanup()
            reject(Error('CHANNEL_CLOSED'))
          }
          const timeout = setTimeout(fail, 4000)
          function cleanup() {
            clearTimeout(timeout)
            socket.onerror = null
            socket.onmessage = null
            socket.onclose = null
            socket.onopen = null
          }
          socket.onclose = fail
          socket.onerror = fail
          socket.onmessage = (e) => {
            cleanup()
            try {
              const { status, result } = JSON.parse(e.data)
              if (status === 200) resolve(result)
              else reject(new ClientError(status, result.error.code, result.error.message))
            } catch {
              reject(Error('BAD_RESPONSE'))
            }
          }
          const send = () => socket.send(JSON.stringify({ workspace: api.workspace, token: api.token, binding, body }))
          if (socket.readyState === WebSocket.OPEN) send()
          else if (socket.readyState === WebSocket.CONNECTING) socket.onopen = send
          else fail()
        })
      } catch (e) {
        close()
        if (e instanceof ClientError) throw e
        nextTry = Date.now() + 60000
      }
    }
    signal.throwIfAborted()
    return api.post(`/bindings/${binding}/poll`, body)
  }
}
