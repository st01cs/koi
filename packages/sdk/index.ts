import { product, capabilitiesSchema, upgradePlanSchema, planIdSchema } from '../contracts/index.ts'
export * from '../contracts/index.ts'
import type { AttachInput, AttachResult, Link, Onboarding } from './onboarding.ts'
export type {
  AttachInput,
  AttachResult,
  Onboarding,
  GrantRequest,
  Agent as RunnerAgent,
  Runner,
  Link as RunnerLink,
} from './onboarding.ts'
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
export type ClientOptions = { version?: 'v1' | 'v2'; baseUrl?: string; token?: string; workspace?: string }
export class Client {
  version: 'v1' | 'v2'
  baseUrl: string
  token: string | undefined
  workspace: string | undefined
  constructor(opts: ClientOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? '').replace(/\/$/, '')
    this.version = opts.version ?? 'v1'
    this.token = opts.token
    this.workspace = opts.workspace
  }
  async request<T = unknown>(method: string, path: string, body?: unknown, key?: string): Promise<T> {
    return this.send<T>(this.version, method, path, body, key)
  }
  v2<T = unknown>(method: string, path: string, body?: unknown, key?: string) {
    return this.send<T>('v2', method, path, body, key)
  }
  private async send<T>(version: 'v1' | 'v2', method: string, path: string, body?: unknown, key?: string): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json', 'X-Koi-Api-Version': version }
    if (version === 'v2') headers['X-Koi-Identity-Model'] = 'bot'
    if (this.token) headers.Authorization = `Bearer ${this.token}`
    if (this.workspace) headers['X-Workspace-Id'] = this.workspace
    if (key) headers['Idempotency-Key'] = key
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const res = await fetch(this.baseUrl + (version === 'v2' ? product.apiV2 : product.api) + path, {
      method,
      headers,
      credentials: 'include',
      redirect: 'error',
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    if (version === 'v2' && res.status === 404 && path === '/capabilities')
      throw new ClientError(409, 'API_VERSION_UNSUPPORTED', 'Requires koi v2 with Bot upgrade preview')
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
  onboarding(botId: string) {
    return this.v2<Onboarding>('GET', `/bots/${encodeURIComponent(botId)}/onboarding`)
  }
  linkRunner(botId: string, runnerId: string, key: string) {
    return this.v2<Link>('POST', `/bots/${encodeURIComponent(botId)}/runners`, { runnerId }, key)
  }
  attachAgent(botId: string, input: AttachInput, key: string) {
    return this.v2<AttachResult>('POST', `/bots/${encodeURIComponent(botId)}/onboarding`, input, key)
  }
  async capabilities() {
    const result = capabilitiesSchema.safeParse(await this.send('v2', 'GET', '/capabilities'))
    if (!result.success || !result.data.capabilities.includes('upgrade-preview'))
      throw new ClientError(409, 'API_VERSION_UNSUPPORTED', 'Requires koi v2 with Bot upgrade preview')
    return result.data
  }
  private async readPlan(path: string) {
    await this.capabilities()
    const result = upgradePlanSchema.safeParse(await this.send('v2', 'GET', path))
    if (!result.success || (this.workspace && result.data.workspaceId !== this.workspace))
      throw new ClientError(502, 'INVALID_RESPONSE', 'Invalid Bot upgrade plan')
    return result.data
  }
  upgradePlan() {
    return this.readPlan('/upgrade/plan?target=bot-model')
  }
  async verifyUpgradePlan(planId: string) {
    if (!planIdSchema.safeParse(planId).success) throw new ClientError(400, 'INVALID_INPUT', 'Expected a plan ID')
    const plan = await this.readPlan('/upgrade/verify?planId=' + planId)
    if (plan.planId !== planId) throw new ClientError(409, 'UPGRADE_PLAN_STALE', 'Refresh the plan')
    return plan
  }
  async download(id: string) {
    const headers: Record<string, string> = {}
    if (this.token) headers.Authorization = `Bearer ${this.token}`
    if (this.workspace) headers['X-Workspace-Id'] = this.workspace
    const r = await fetch(
      `${this.baseUrl}${this.version === 'v2' ? product.apiV2 : product.api}/files/${encodeURIComponent(id)}`,
      {
        headers,
        credentials: 'include',
        redirect: 'error',
      },
    )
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
