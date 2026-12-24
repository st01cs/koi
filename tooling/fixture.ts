import { randomBytes } from 'node:crypto'
import { Client, type Workspace, type Me, type Project, type Actor } from '../packages/sdk/index.ts'
export const baseUrl = process.env.API_URL ?? 'http://127.0.0.1:4310'
export async function human(name: string) {
  const email = `check-${randomBytes(8).toString('hex')}@example.test`,
    password = randomBytes(20).toString('hex')
  const res = await fetch(baseUrl + '/api/v1/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, email, password }),
  })
  if (!res.ok) throw Error('register: ' + (await res.text()))
  const cookie = res.headers
    .getSetCookie()
    .map((s) => s.split(';')[0])
    .join('; ')
  const user = (await res.json()) as Me
  async function post<T>(path: string, body: unknown, workspace?: string, version: 'v1' | 'v2' = 'v1'): Promise<T> {
    const r = await fetch(baseUrl + '/api/' + version + path, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', ...(workspace ? { 'x-workspace-id': workspace } : {}) },
      body: JSON.stringify(body),
    })
    if (!r.ok) throw Error(`${path}: ` + (await r.text()))
    return r.json()
  }
  return { email, password, post, actor: user.actor }
}
export async function fixture(workspaceName = 'Test', key = 'WEB', projectName = 'Engineering') {
  const owner = await human('林夏'),
    workspace = await owner.post<Workspace>('/workspaces', { name: workspaceName })
  const { token } = await owner.post<{ token: string }>('/tokens', {}, workspace.id)
  const admin = new Client({ baseUrl, token, workspace: workspace.id })
  const project = await admin.post<Project>('/projects', { key, name: projectName })
  async function agent(name: string, capabilities: string[] = []) {
    const result = await admin.post<{ actor: Actor; token: string }>('/agents', { name, role: 'member', capabilities })
    return { ...result, client: new Client({ baseUrl, workspace: workspace.id, token: result.token }) }
  }
  return { admin, owner, agent, workspace, project }
}
