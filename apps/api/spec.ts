import { z } from 'zod'
import {
  actorSchema,
  issueSchema,
  product,
  capabilitiesSchema,
  upgradePlanSchema,
  planIdSchema,
} from '../../packages/contracts/index.ts'
import { operations } from '../../packages/operations/index.ts'
const normalize = (path: string) => path.replace(/:\w+|\{\w+\}/g, ':id')
const schema = (type: z.ZodType) => {
  const { $schema, ...rest } = z.toJSONSchema(type, { target: 'draft-2020-12', io: 'input' })
  return rest
}
export function describe(method: string, path: string) {
  const op = operations.find(
    (o) => o.method === method && normalize(o.path) === normalize(path) && o.name !== 'comment',
  )
  const params = [...path.matchAll(/:(\w+)/g)].map((m) => ({
    name: m[1],
    in: 'path',
    required: true,
    schema: { type: 'string' },
  }))
  const args = op?.input.shape ?? {}
  const properties = Object.fromEntries(
    Object.entries(args)
      .filter(([k]) => !op?.targets.includes(k) && k !== 'idempotencyKey')
      .map(([key, v]) => [key, schema(v as z.ZodType)]),
  )
  const required = Object.entries(args)
    .filter(([k, v]) => k in properties && !(v as z.ZodType).safeParse(undefined).success)
    .map(([k]) => k)
  const issue =
    /^\/issues(?:\/:ref(?:\/(?:transition|accept|claim|release|decline))?)?$/.test(path) && method !== 'DELETE'
  const result = issue
    ? path === '/issues' && method === 'GET'
      ? {
          type: 'object',
          properties: {
            total: { type: 'integer' },
            items: { type: 'array', items: { $ref: '#/components/schemas/Issue' } },
          },
        }
      : { $ref: '#/components/schemas/Issue' }
    : {}
  return {
    summary: op?.description ?? `${method} ${path}`,
    parameters: [
      ...params,
      ...(method === 'GET'
        ? Object.entries(properties).map(([name, schema]) => ({
            name,
            schema,
            in: 'query',
            required: required.includes(name),
          }))
        : [{ name: 'Idempotency-Key', in: 'header', schema: { type: 'string' } }]),
    ],
    ...(method !== 'GET' && op
      ? { requestBody: { content: { 'application/json': { schema: { type: 'object', properties, required } } } } }
      : {}),
    responses: {
      200: {
        description: 'Success',
        content: {
          [path === '/files/:id'
            ? 'application/octet-stream'
            : path === '/stream'
              ? 'text/event-stream'
              : 'application/json']: { schema: result },
        },
      },
      default: {
        description: 'Request failed',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
      },
    },
  }
}
export function openapi(paths: Record<string, Record<string, unknown>>) {
  for (const path of ['/me', '/health', '/register', '/login', '/logout', '/workspaces', '/stream']) {
    const method = ['/me', '/health', '/stream'].includes(path) ? 'GET' : 'POST'
    paths[path] = {
      [method.toLowerCase()]: {
        ...describe(method, path),
        ...(['/health', '/login', '/register'].includes(path) ? { security: [] } : {}),
      },
    }
  }
  return {
    openapi: '3.1.0',
    info: { title: product.name, version: '1.0.0' },
    servers: [{ url: product.api }],
    paths,
    security: [
      { bearer: [], workspace: [] },
      { session: [], workspace: [] },
    ],
    components: {
      securitySchemes: {
        bearer: { type: 'http', scheme: 'bearer' },
        session: { type: 'apiKey', in: 'cookie', name: 'better-auth.session_token' },
        workspace: { type: 'apiKey', in: 'header', name: 'X-Workspace-Id' },
      },
      schemas: {
        Issue: schema(issueSchema),
        Actor: schema(actorSchema),
        Error: schema(
          z.object({ error: z.object({ code: z.string(), message: z.string(), requestId: z.string().optional() }) }),
        ),
      },
    },
  }
}

export function upgradeSpec() {
  const { components, security } = openapi({})
  const headers = [
    { name: 'X-Koi-Api-Version', in: 'header', schema: schema(z.literal('v2')) },
    { name: 'X-Koi-Identity-Model', in: 'header', schema: schema(z.literal('bot')) },
  ]
  const response = (name: string) => ({
    description: name,
    content: { 'application/json': { schema: { $ref: '#/components/schemas/' + name } } },
  })
  function plan(name: string, input: z.ZodType) {
    return {
      get: {
        parameters: [...headers, { name, in: 'query', required: true, schema: schema(input) }],
        responses: { 200: response('UpgradePlan'), default: response('Error') },
      },
    }
  }
  return {
    openapi: '3.1.0',
    info: { title: product.name, version: '2.0.0' },
    servers: [{ url: product.apiV2 }],
    security,
    paths: {
      '/capabilities': {
        get: {
          security: [],
          parameters: headers,
          responses: { 200: response('Capabilities'), default: response('Error') },
        },
      },
      '/upgrade/plan': plan('target', z.literal('bot-model')),
      '/upgrade/verify': plan('planId', planIdSchema),
    },
    components: {
      securitySchemes: components.securitySchemes,
      schemas: {
        ...components.schemas,
        Capabilities: schema(capabilitiesSchema),
        UpgradePlan: schema(upgradePlanSchema),
      },
    },
  }
}
