import type { ContentDocument, VisualBlock, VisualDataset } from '../contracts/visual.ts'
export type { ContentDocument } from '../contracts/visual.ts'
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
export type Transport = (url: string, init: RequestInit) => Promise<Response>
export type ClientOptions = {
  transport?: Transport
  version?: 'v1' | 'v2'
  baseUrl?: string
  token?: string
  workspace?: string
}
export class Client {
  version: 'v1' | 'v2'
  baseUrl: string
  token: string | undefined
  workspace: string | undefined
  private readonly transport: Transport
  constructor(opts: ClientOptions = {}) {
    this.transport = opts.transport ?? ((url, init) => fetch(url, init))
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
    const res = await this.transport(this.baseUrl + (version === 'v2' ? product.apiV2 : product.api) + path, {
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
  visualDiscover() {
    return this.v2<{
      name: string
      version: 1
      submit: boolean
      instructions: string
      components: Record<string, string[]>
      example?: ContentDocument
    }>('GET', '/visual')
  }
  async visualValidate(
    content: ContentDocument,
    repair?: (block: Readonly<VisualBlock>, error: ClientError) => Promise<string>,
  ) {
    const blocks = [...content.blocks]
    let attempts = 0
    for (;;) {
      try {
        return await this.v2<{ content: ContentDocument; summary: string }>('POST', '/visual/validate', {
          content: { ...content, blocks },
        })
      } catch (error) {
        if (!repair || !(error instanceof ClientError) || error.status !== 400 || error.code !== 'INVALID_CONTENT')
          throw error
        const details = error.details
        const match =
          details !== null &&
          typeof details === 'object' &&
          'path' in details &&
          /^blocks\.(\d+)\.source$/.exec(String(details.path))
        if (!match) throw error
        const index = Number(match[1])
        const block = blocks[index]
        if (block?.type !== 'visual') throw error
        blocks[index] =
          attempts++ < 2 ? { ...block, source: await repair(block, error) } : { type: 'text', text: block.summary }
      }
    }
  }
  visualChart(input: { title: string; x: string; y: string; summary: string; rows: VisualDataset }) {
    return this.v2<{ content: ContentDocument; summary: string }>('POST', '/visual/chart', input)
  }
  readContent(owner: { recordId: string } | { conversationId: string; messageId: string }, revision?: number) {
    const path =
      'recordId' in owner
        ? `/records/${encodeURIComponent(owner.recordId)}`
        : `/conversations/${encodeURIComponent(owner.conversationId)}/messages/${encodeURIComponent(owner.messageId)}`
    return this.v2<ContentDocument>(
      'GET',
      `${path}/content${revision === undefined ? '' : `?revision=${encodeURIComponent(revision)}`}`,
    )
  }
  submitContent(target: { conversationId: string } | { issueId: string }, content: ContentDocument, key: string) {
    return 'conversationId' in target
      ? this.v2('POST', `/conversations/${encodeURIComponent(target.conversationId)}/messages`, { content }, key)
      : this.v2('POST', '/records', { kind: 'comment', issueId: target.issueId, data: {}, content }, key)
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
    const r = await this.transport(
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
