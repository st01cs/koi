import { X509Certificate } from 'node:crypto'
import { request } from 'node:https'
import { isIP } from 'node:net'
import { connect } from 'node:tls'
import { z } from 'zod'
import type { Transport } from '../../packages/sdk/index.ts'
import type { DesktopStore } from './desktop-store.ts'
import { runnerCA } from './local.ts'

// One desktop service can serve multiple tenants. Never change process-wide TLS defaults.
export function desktopTransport(store: DesktopStore): Transport {
  return async (url, init) => {
    const target = new URL(url)
    const pem = store.rootCA(target.origin)
    if (pem === undefined) return fetch(url, init)
    if (
      target.protocol !== 'https:' ||
      target.username ||
      target.password ||
      (init.body != null && typeof init.body !== 'string')
    )
      throw Error('INVALID_REQUEST')
    const ca = runnerCA(pem).toString()
    return new Promise<Response>((resolve, reject) => {
      const req = request(
        target,
        {
          ca,
          agent: false,
          rejectUnauthorized: true,
          method: init.method ?? 'GET',
          headers: Object.fromEntries(new Headers(init.headers)),
          signal: init.signal ?? AbortSignal.timeout(30000),
        },
        (res) => {
          const status = res.statusCode ?? 500
          res.on('error', reject)
          if (status >= 300 && status < 400) {
            res.destroy()
            reject(Error('REDIRECT'))
            return
          }
          const chunks: Buffer[] = []
          let size = 0
          res.on('data', (chunk: Buffer) => {
            size += chunk.length
            if (size > 32 * 1024 * 1024) res.destroy(Error('RESPONSE_TOO_LARGE'))
            else chunks.push(chunk)
          })
          res.on('end', () => {
            try {
              resolve(new Response(status === 204 || status === 205 ? null : Buffer.concat(chunks), { status }))
            } catch (error) {
              reject(error)
            }
          })
        },
      )
      req.on('error', reject)
      req.end(init.body ?? undefined)
    })
  }
}
export function tlsError(error: unknown) {
  const code = String(
    (error as NodeJS.ErrnoException)?.code ?? (error as { cause?: NodeJS.ErrnoException })?.cause?.code ?? '',
  )
  if (code === 'ERR_TLS_CERT_ALTNAME_INVALID') return 'hostname'
  if (code === 'CERT_HAS_EXPIRED' || code === 'CERT_NOT_YET_VALID') return 'validity'
  if (/CERT|ISSUER|SELF_SIGNED|VERIFY_LEAF/.test(code)) return 'untrusted'
  return 'network'
}
export async function checkTLS(store: DesktopStore, url: string, candidate?: string) {
  const target = new URL(url)
  if (target.protocol !== 'https:') return
  const host = target.hostname.replace(/^\[|\]$/g, '')
  const pem = candidate ?? store.rootCA(target.origin)
  const ca = pem === undefined ? {} : { ca: runnerCA(pem).toString() }
  await new Promise<void>((resolve, reject) => {
    const socket = connect(
      {
        host,
        port: Number(target.port || 443),
        ...(isIP(host) ? {} : { servername: host }),
        ...ca,
        rejectUnauthorized: true,
      },
      () => {
        socket.destroy()
        resolve()
      },
    )
    const timer = setTimeout(() => socket.destroy(Error('TIMEOUT')), 8000)
    socket.once('close', () => clearTimeout(timer))
    socket.on('error', reject)
  })
}
const command = z.strictObject({
  action: z.enum(['inspectCA', 'saveCA', 'removeCA', 'showCA']),
  baseUrl: z.url(),
  pem: z.string().max(16384).optional(),
  fingerprint: z.string().optional(),
})
export async function trustCommand(store: DesktopStore, input: unknown) {
  const parsed = command.safeParse(input)
  if (!parsed.success) return undefined
  const { action, baseUrl, pem, fingerprint } = parsed.data
  const url = new URL(baseUrl)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return { problem: 'https' }
  const { origin } = url
  const saved = store.rootCA(origin)
  if (action === 'removeCA') {
    if (!saved || !fingerprint || new X509Certificate(saved).fingerprint256 !== fingerprint)
      return { problem: 'changed' }
    store.setRootCA(origin, null)
    return { origin, removed: true }
  }
  if (action === 'showCA' && !saved) return { origin }
  try {
    const cert = action === 'showCA' ? new X509Certificate(saved!) : runnerCA(pem ?? '')
    const info = { origin, subject: cert.subject, expires: cert.validTo, fingerprint: cert.fingerprint256 }
    if (action === 'saveCA') {
      if (fingerprint !== info.fingerprint) return { problem: 'changed' }
      try {
        await checkTLS(store, origin, cert.toString())
      } catch (error) {
        return { problem: tlsError(error) }
      }
      if (saved !== store.rootCA(origin)) return { problem: 'changed' }
      store.setRootCA(origin, cert.toString())
    }
    return info
  } catch {
    return { problem: 'invalidCA' }
  }
}
