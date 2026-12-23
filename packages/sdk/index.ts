import { product } from '../contracts/index.ts'
export * from '../contracts/index.ts'
export class ClientError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message)
    this.name = 'ClientError'
  }
}
export type ClientOptions = { baseUrl?: string; token?: string; workspace?: string }
export class Client {
  baseUrl: string
  token: string | undefined
  workspace: string | undefined
  constructor(opts: ClientOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? '').replace(/\/$/, '')
    this.token = opts.token
    this.workspace = opts.workspace
  }
  async request<T = unknown>(method: string, path: string, body?: unknown, key?: string): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (this.token) headers.Authorization = `Bearer ${this.token}`
    if (this.workspace) headers['X-Workspace-Id'] = this.workspace
    if (key) headers['Idempotency-Key'] = key
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const res = await fetch(this.baseUrl + product.api + path, {
      method,
      headers,
      credentials: 'include',
      redirect: 'error',
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    if (res.status === 204) return undefined as T
    const response = await res.json().catch(() => {
      throw new ClientError(res.status, 'INVALID_RESPONSE', 'Expected JSON')
    })
    if (!res.ok)
      throw new ClientError(
        res.status,
        response.error?.code ?? 'HTTP_ERROR',
        response.error?.message ?? res.statusText,
        response.error?.details,
      )
    return response as T
  }
  async download(id: string) {
    const headers: Record<string, string> = {}
    if (this.token) headers.Authorization = `Bearer ${this.token}`
    if (this.workspace) headers['X-Workspace-Id'] = this.workspace
    const r = await fetch(`${this.baseUrl}${product.api}/files/${encodeURIComponent(id)}`, {
      headers,
      credentials: 'include',
      redirect: 'error',
    })
    if (!r.ok) throw new ClientError(r.status, 'DOWNLOAD_FAILED', 'File unavailable')
    return new Uint8Array(await r.arrayBuffer())
  }
  get<T = unknown>(path: string) {
    return this.request<T>('GET', path)
  }
  post<T = unknown>(path: string, body?: unknown, key?: string) {
    return this.request<T>('POST', path, body, key)
  }
  patch<T = unknown>(path: string, body: unknown, key?: string) {
    return this.request<T>('PATCH', path, body, key)
  }
  delete<T = unknown>(path: string, body?: unknown) {
    return this.request<T>('DELETE', path, body)
  }
}
