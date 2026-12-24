import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { capabilitiesSchema, planIdSchema, product } from '../../../packages/contracts/index.ts'
import { fail } from '../core.ts'
import { identity, tenant, transaction } from '../session.ts'
import { upgradeSpec } from '../spec.ts'
import { inspectPlan } from './plan.ts'

const base = product.apiV2
const planQuery = z.strictObject({ target: z.literal('bot-model') })
const verifyQuery = z.strictObject({ planId: planIdSchema })

async function preview(req: FastifyRequest, expected?: string) {
  const user = await identity(req)
  const workspaceId = req.headers['x-workspace-id']?.toString() ?? user.space
  if (!workspaceId) fail(400, 'WORKSPACE_REQUIRED')
  return transaction(async (db) => {
    await db.query('set transaction isolation level repeatable read, read only')
    const c = await tenant(db, user, workspaceId)
    if (
      !c.admin ||
      user.readOnly ||
      c.actor.type !== 'human' ||
      (await db.query(`select from project_roles where actor_id=principal() and role='none' limit 1`)).rowCount
    )
      fail(403, 'FORBIDDEN', 'Requires a human administrator with access to the whole workspace')
    if (c.workspace.botModel) fail(409, 'BOT_ALREADY_ENABLED')
    const plan = await inspectPlan(db, workspaceId)
    if (expected && expected !== plan.planId)
      fail(409, 'UPGRADE_PLAN_STALE', 'Source changed. Run koi upgrade plan --target bot-model again.')
    return plan
  })
}

export function registerUpgrade(api: FastifyInstance, frozen: boolean, paths: Record<string, Record<string, unknown>>) {
  const capabilities = capabilitiesSchema.parse({
    apiVersion: 'v2',
    identityModel: 'bot',
    stage: frozen ? 'preflight' : 'live',
    capabilities: frozen
      ? ['upgrade-preview']
      : [
          'upgrade-preview',
          'bots',
          'home',
          'routing',
          'dispatch',
          'delivery',
          'chat',
          'memory',
          'skills',
          'activity',
          'pending',
        ],
    legacyWrites: !frozen,
  })
  api.addHook('onRequest', async (req, reply) => {
    const route = req.routeOptions.url ?? ''
    const v2 = route.startsWith(base + '/')
    if (!v2 && !route.startsWith(product.api + '/')) return
    const version = v2 ? 'v2' : 'v1'
    reply.header('X-Koi-Api-Version', version)
    const requested = req.headers['x-koi-api-version']
    const model = req.headers['x-koi-identity-model']
    if ((requested !== undefined && requested !== version) || (model !== undefined && model !== (v2 ? 'bot' : 'agent')))
      fail(409, 'API_VERSION_UNSUPPORTED', 'Check /api/v2/capabilities and use the matching client')
    if (
      req.method === 'GET' ||
      req.method === 'HEAD' ||
      route === product.api + '/login' ||
      route === product.api + '/logout'
    )
      return
    if (frozen)
      fail(
        409,
        'LEGACY_WRITE_DISABLED',
        'Bot preview is read-only. Upgrade the client; Bot membership and Agent configuration are separate operations.',
      )
  })
  api.get(base + '/capabilities', async () => capabilities)
  const spec = upgradeSpec()

  api.get(base + '/openapi.json', async () => ({ ...spec, paths: { ...paths, ...spec.paths } }))
  api.get(base + '/upgrade/plan', async (req) => {
    planQuery.parse(req.query)
    return preview(req)
  })
  api.get(base + '/upgrade/verify', async (req) => preview(req, verifyQuery.parse(req.query).planId))
  api.post(base + '/agents', async () => fail(409, 'LEGACY_WRITE_DISABLED'))
}
