import { z } from 'zod'

export const capabilitiesSchema = z.object({
  apiVersion: z.literal('v2'),
  identityModel: z.literal('bot'),
  stage: z.enum(['preflight', 'live']),
  capabilities: z.array(z.string()),
  legacyWrites: z.boolean(),
})
export const planIdSchema = z.string().regex(/^[0-9a-f]{64}$/)
const count = z.int().nonnegative()
export const upgradePlanSchema = z.object({
  version: z.literal(1),
  workspaceId: z.uuid(),
  planId: planIdSchema,
  target: z.literal('bot-model'),
  status: z.enum(['blocked', 'ready']),
  totals: z.object({
    legacyAgents: count,
    targetBots: count,
    splitIdentities: count,
    credentials: count,
    bindings: count,
    activeRuns: count,
    rules: count,
    hooks: count,
    dispatchLeases: count,
    jobs: count,
    assignments: count,
    events: count,
  }),
  identities: z.array(
    z.object({
      actorId: z.uuid(),
      name: z.string(),
      action: z.enum(['preserve', 'split', 'system', 'review']),
      state: z.string(),
    }),
  ),
  findings: z.array(
    z.object({
      code: z.enum([
        'MISSING_PROFILE',
        'MISSING_MAINTAINER',
        'ORPHAN_REFERENCE',
        'PRIVILEGED_ROLE',
        'SYSTEM_IDENTITY',
        'SPLIT_IDENTITY',
        'ROTATE_CREDENTIALS',
        'REVIEW_BINDINGS',
        'ACTIVE_RUNS',
        'DISPATCH_LEASES',
      ]),
      severity: z.enum(['blocker', 'warning']),
      count: z.int().positive(),
    }),
  ),
})
export type UpgradePlan = z.infer<typeof upgradePlanSchema>
