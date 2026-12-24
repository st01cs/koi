import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import Fastify from 'fastify'
import { Client, ClientError, type Me, product } from '../../packages/sdk/index.ts'
import {
  botCapabilities,
  catalog,
  discover,
  discovery,
  execute,
  failure,
  type ApiVersion,
} from '../../packages/operations/index.ts'

async function call(action: () => Promise<unknown>) {
  try {
    const value = await action()
    const structuredContent =
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : { result: value ?? null }
    return { content: [{ type: 'text' as const, text: JSON.stringify(structuredContent) }], structuredContent }
  } catch (e) {
    const structuredContent = failure(e)
    return {
      isError: true,
      content: [{ type: 'text' as const, text: JSON.stringify(structuredContent) }],
      structuredContent,
    }
  }
}
export async function tools(client: Client, extended = false) {
  const server = new McpServer({ name: product.name, version: client.version === 'v2' ? '2.0.0' : '1.0.0' })
  const tier = extended ? 'extended' : 'core'
  let unavailable: unknown
  if (client.version === 'v2') {
    try {
      await botCapabilities(client)
    } catch (error) {
      unavailable = error
    }
  }
  server.registerTool(
    'discover',
    {
      description: 'Inspect available actions, workflows, capabilities and tool parameters / 能力发现',
      inputSchema: discovery,
      annotations: { readOnlyHint: true },
    },
    (params) => call(() => (unavailable ? Promise.reject(unavailable) : discover(client, params, tier))),
  )
  for (const op of catalog(client.version, tier)) {
    if (unavailable && op.name !== 'capabilities') continue
    server.registerTool(
      op.name.replaceAll(' ', '_'),
      { description: op.description, inputSchema: op.input, annotations: { readOnlyHint: op.method === 'GET' } },
      (params) => call(() => execute(client, op, params)),
    )
  }
  return server
}

export function remote(baseUrl: string, extended = false, version: ApiVersion = 'v1') {
  const app = Fastify({ bodyLimit: 8 * 1024 * 1024 })
  const handler = createMcpHandler(({ authInfo }) => {
    if (!authInfo) throw new Error('Authentication required')
    return tools(new Client({ baseUrl, version, token: authInfo.token, workspace: authInfo.clientId }), extended)
  })
  app.addHook('onClose', () => handler.close())
  app.route({
    method: ['GET', 'POST', 'DELETE'],
    url: '/mcp',
    async handler(request, reply) {
      const token = request.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1]
      const workspace = request.headers['x-workspace-id']
      if (request.headers.origin && request.headers.origin !== process.env.MCP_ALLOWED_ORIGIN)
        return reply.code(403).send({ error: { code: 'INVALID_ORIGIN' } })
      if (!token)
        return reply
          .code(401)
          .header('WWW-Authenticate', 'Bearer')
          .send({ error: { code: 'UNAUTHENTICATED' } })
      if (typeof workspace !== 'string' || !/^[-\w]+$/.test(workspace))
        return reply.code(400).send({ error: { code: 'WORKSPACE_REQUIRED' } })
      try {
        const requested = request.headers['x-koi-api-version']
        if (requested && requested !== version)
          throw new ClientError(409, 'API_VERSION_UNSUPPORTED', `This MCP server uses ${version}`)
        const me = await new Client({ baseUrl, version, token, workspace }).get<Me>('/me')
        if (me.workspace?.id !== workspace)
          throw new ClientError(403, 'WORKSPACE_DENIED', 'Credential cannot select this workspace')
      } catch (e) {
        return reply.code(e instanceof ClientError ? e.status : 503).send(failure(e))
      }
      const headers = new Headers()
      for (const [name, value] of Object.entries(request.headers))
        if (typeof value === 'string' && name !== 'content-length') headers.set(name, value)
      const incoming = new Request('http://localhost/mcp', {
        headers,
        method: request.method,
        ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}),
      })
      const response = await handler.fetch(incoming, { authInfo: { token, clientId: workspace, scopes: [] } })
      return reply.send(response)
    },
  })
  return app
}
