import { lease } from './bots/dispatch/index.ts'
import { device } from './bots/routing/index.ts'
import { register as bots } from './bots/index.ts'
import { describe, openapi } from './spec.ts'
import { randomUUID } from 'node:crypto'
import { registerVisual } from './visual.ts'
import { registerChannel } from './channel.ts'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import Fastify, { LogController } from 'fastify'
import rateLimit from '@fastify/rate-limit'
import serve from '@fastify/static'
import { z } from 'zod'
import { registerUpgrade } from './preflight/index.ts'
import { pool, origin, frozen } from './config.ts'
import { authenticate, identity, me, newSpace, tenant, transaction } from './session.ts'
import { digest, register } from './routes.ts'
import { Download, Fault, fail, type Register } from './core.ts'
import { register as execution } from '../../modules/execution/index.ts'
import { register as migration } from '../../modules/migration/index.ts'
import { register as automation, registerRules } from '../../modules/automation/index.ts'
import { product } from '../../packages/contracts/index.ts'
const api = Fastify({
  genReqId: () => randomUUID(),
  logger: { level: process.env.LOG_LEVEL ?? 'warn', redact: ['req.headers.authorization', 'req.headers.cookie'] },
  logController: new LogController({ disableRequestLogging: true }),
  bodyLimit: 32 * 1024 * 1024,
})
const base = product.api

await api.register(rateLimit, { global: false })
api.addHook('onRequest', async (req, reply) => {
  reply
    .header('x-request-id', req.id)
    .header('x-content-type-options', 'nosniff')
    .header('x-frame-options', 'DENY')
    .header('referrer-policy', 'same-origin')
    .header('cache-control', 'no-store')
  if (
    req.headers.origin &&
    req.headers.origin !== origin &&
    !(origin.startsWith('http://127.0.0.1:') && req.headers.origin === origin.replace('127.0.0.1', 'localhost'))
  )
    fail(403, 'ORIGIN_DENIED')
})
api.setErrorHandler((err: unknown, req, reply) => {
  if (err instanceof z.ZodError)
    err = new Fault(
      400,
      'INVALID_INPUT',
      'Invalid request',
      err.issues.map((i) => ({ path: i.path, code: i.code })),
    )
  if (err instanceof Error && 'code' in err && err.code === 'INVALID_CONTENT' && 'path' in err)
    err = new Fault(400, err.code, err.message, { path: err.path })
  if (!(err instanceof Fault)) {
    const e = err as { code?: string; statusCode?: number; message?: string; stack?: string }
    const status =
      e.statusCode ??
      (
        { '23505': 409, '23503': 422, '23514': 422, '22P02': 400, '42501': 403, '40P01': 409 } as Record<string, number>
      )[e.code ?? ''] ??
      500
    if (status >= 500)
      req.log.error({ requestId: req.id, code: e.code, trace: e.stack?.split('\n').slice(1, 4) }, 'request failed')
    err = new Fault(
      status,
      status === 409 ? 'CONFLICT' : status === 403 ? 'FORBIDDEN' : status >= 500 ? 'INTERNAL_ERROR' : 'INVALID_REQUEST',
      status >= 500 ? 'Request failed' : 'Request rejected',
    )
  }
  const f = err as Fault
  reply.code(f.status).send({ error: { code: f.code, message: f.message, details: f.details, requestId: req.id } })
})
const v2routes: Record<string, Record<string, unknown>> = {}
registerUpgrade(api, frozen, v2routes)
if (!frozen) await registerChannel(api)
else
  api.get(base + '/channel', async () =>
    fail(409, 'LEGACY_WRITE_DISABLED', 'Legacy Runner access is disabled during preflight'),
  )
api.get(base + '/health', async () => {
  await pool.query('select 1')
  return { status: 'ok' }
})
for (const action of ['register', 'login', 'logout'] as const)
  api.post(`${base}/${action}`, { config: { rateLimit: { max: 50, timeWindow: 60000 } } }, async (req, res) =>
    authenticate(req, res, action),
  )
api.get(base + '/me', async (req) => me(await identity(req), req.headers['x-workspace-id']?.toString()))
api.post(base + '/workspaces', async (req) => newSpace(await identity(req), req.body))
const routes: Record<string, Record<string, unknown>> = {}
function registrar(base: string, routes: Record<string, Record<string, unknown>>): Register {
  const v2 = base === product.apiV2
  return (method, path, handle, access) => {
    if (v2 && /^\/(agents|identities|capabilities)(\/|$)/.test(path)) return
    const spec = path.replace(/:(\w+)/g, '{$1}')
    routes[spec] ??= {}
    routes[spec][method.toLowerCase()] = describe(method, path)
    api.route({
      method,
      url: base + path,
      handler: async (req, res) => {
        if (
          v2 &&
          method === 'POST' &&
          ['/devices/:id/pair', '/devices/:id/report', '/devices/:id/renew'].includes(path)
        )
          return transaction((db) =>
            device(
              db,
              req.headers['x-workspace-id'],
              (req.params as { id: string }).id,
              path.endsWith('/pair') ? 'pair' : path.endsWith('/renew') ? 'renew' : 'report',
              req.body,
            ),
          )
        const user = await identity(req),
          space = req.headers['x-workspace-id']?.toString() ?? user.space
        if (!space) fail(400, 'WORKSPACE_REQUIRED')
        const result = await transaction(async (db) => {
          const c = await tenant(db, user, space)
          await db.query(`select set_config('app.request_id',$1,true)`, [req.id])
          const writing = method !== 'GET'
          if (v2 !== Boolean(c.workspace.botModel))
            fail(
              409,
              v2 ? 'BOT_UPGRADE_REQUIRED' : 'LEGACY_WRITE_DISABLED',
              'Use the API version advertised for this workspace',
            )
          if (
            c.actor.role === 'none' ||
            (access && !c.admin) ||
            (writing && (user.readOnly || c.actor.role === 'viewer'))
          )
            fail(403, 'FORBIDDEN')
          c.params = req.params as Record<string, string>
          c.query = req.query as Record<string, string>
          c.body = z.record(z.string(), z.unknown()).parse(req.body ?? {})
          if (
            writing &&
            c.actor.type !== 'human' &&
            !['/runs/:id/heartbeat', '/runs/:id/cancel', '/runs/:id/finish'].includes(path) &&
            (
              await db.query(
                `select from runs where actor_id=$1 and status in ('running','suspended') and lease_until>now() and data->>'scope'='read'`,
                [user.id],
              )
            ).rowCount
          )
            fail(403, 'READ_ONLY_RUN')
          const key =
            writing && req.headers['idempotency-key']
              ? z.string().min(1).max(180).parse(req.headers['idempotency-key'])
              : null
          if (!key) return handle(c)
          await db.query(`select pg_advisory_xact_lock(hashtextextended($1,1))`, [space + user.id + key])
          const grants = (
            await db.query('select project_id,role from project_roles where actor_id=principal() order by project_id')
          ).rows
          const fingerprint = digest(JSON.stringify([method, req.url, c.body, c.actor.role, grants]))
          const prev = (await db.query(`select * from receipts where key=$1 and actor_id=$2`, [key, user.id])).rows[0]
          if (prev) {
            if (prev.fingerprint !== fingerprint) fail(409, 'IDEMPOTENCY_CONFLICT')
            if (prev.response.redacted) fail(409, 'SECRET_ALREADY_ISSUED')
            return prev.response
          }
          const response = await handle(c)
          const json = JSON.stringify(response ?? null)
          await db.query(`insert into receipts(actor_id,key,fingerprint,response) values ($1,$2,$3,$4)`, [
            user.id,
            key,
            fingerprint,
            /"(token|secret|pairCode|credential)":/i.test(json) ? '{"redacted":true}' : json,
          ])
          return response
        })
        if (result instanceof Download)
          return res
            .type('application/octet-stream')
            .header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(result.name)}`)
            .send(result.file)
        return result
      },
    })
  }
}
const add = registrar(base, routes)
const modern = registrar(product.apiV2, v2routes)
api.post(product.apiV2 + '/devices/:id/lease', async (req) =>
  transaction((db) => lease(db, req.headers['x-workspace-id'], (req.params as { id: string }).id, req.body)),
)
v2routes['/devices/{id}/lease'] = { post: describe('POST', '/devices/:id/lease') }
for (const registerShared of [register, execution, migration]) {
  registerShared(add)
  registerShared(modern)
}
automation(add)
registerRules(modern)
registerVisual(modern)
bots(modern)
api.get(product.apiV2 + '/me', async (req) => me(await identity(req), req.headers['x-workspace-id']?.toString()))
api.post(product.apiV2 + '/workspaces', async (req) => newSpace(await identity(req), req.body, true))
v2routes['/workspaces'] = { post: describe('POST', '/workspaces') }
v2routes['/me'] = { get: describe('GET', '/me') }
const spec = openapi(routes)
api.get(base + '/openapi.json', async () => spec)
for (const prefix of [base, product.apiV2])
  api.get(prefix + '/stream', async (req, res) => {
    const space = z.uuid().parse((req.query as Record<string, string>).workspaceId ?? req.headers['x-workspace-id'])
    let after = z.coerce
      .number()
      .int()
      .min(0)
      .parse(req.headers['last-event-id'] ?? 0)
    let initial = !req.headers['last-event-id']
    async function poll() {
      const user = await identity(req)
      return transaction(async (db) => {
        const c = await tenant(db, user, space)
        if (c.actor.role === 'none') fail(403, 'FORBIDDEN')
        return (
          await db.query(
            'select seq,action,id,issue_id as "issueId" from events where seq>$1 order by seq ' +
              (initial ? 'desc limit 1' : 'asc limit 250'),
            [after],
          )
        ).rows
      })
    }
    let batch = await poll()
    res.hijack()
    res.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'X-Accel-Buffering': 'no',
    })
    res.raw.write('retry: 2000\n\n')
    try {
      while (!res.raw.destroyed) {
        initial = false
        for (const row of batch) {
          after = Number(row.seq)
          res.raw.write(`id: ${after}\ndata: ${JSON.stringify(row)}\n\n`)
        }
        if (batch.length < 250) await delay(650)
        batch = await poll()
      }
    } finally {
      res.raw.end()
    }
  })
if (existsSync('apps/web/dist')) await api.register(serve, { root: resolve('apps/web/dist') })
const address = await api.listen({ port: Number(process.env.PORT ?? 4310), host: process.env.HOST ?? '127.0.0.1' })
console.log(`API ${address}`)
