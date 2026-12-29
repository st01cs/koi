import { z } from 'zod'

export const engine = z.enum(['codex', 'claude', 'gemini', 'opencode'])
const key = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/)
const name = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^\p{Cc}]+$/u)
export const modelName = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,149}$/)
export const profile = z.strictObject({
  key,
  engine,
  name,
  version: name.optional(),
  auth: z.enum(['local', 'apiKey']),
  status: z.enum(['ready', 'login', 'unknown', 'unsupported']),
  model: modelName.optional(),
  fingerprint: key,
})
export type Profile = z.infer<typeof profile>
export const runnerLink = z.strictObject({ runnerId: z.uuid() })
const minutes = z.int().positive().max(525600).optional()
export const linkAction = z.strictObject({ action: z.enum(['pause', 'resume', 'detach', 'cancel', 'stop']), minutes })
export const projectScope = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('none') }),
  z.strictObject({
    type: z.literal('selected'),
    projectIds: z
      .array(z.uuid())
      .min(1)
      .max(100)
      .refine((ids) => new Set(ids).size === ids.length),
  }),
  z.strictObject({ type: z.literal('workspace'), workspaceId: z.uuid() }),
])
export type ProjectScope = z.infer<typeof projectScope>
const mapping = {
  projectScope: projectScope.optional(),
  projectId: z.uuid().optional(),
  repository: key.optional(),
  mode: z.enum(['scratch', 'worktree', 'checkout']).optional(),
  directWrite: z.boolean().optional(),
}
export const enableBackground = z.strictObject({
  action: z.literal('enableBackground'),
  version: z.int().positive(),
  consent: z.literal(true),
  dailyRuns: z.int().positive().max(100000),
})
export const agentAction = z.strictObject({
  action: z.enum([...linkAction.shape.action.options, 'default', 'unset', 'rename', 'map']),
  minutes,
  name: name.optional(),
  ...mapping,
})
export const draft = z.strictObject({
  runnerId: z.uuid().optional(),
  profile: key.optional(),
  fingerprint: key.optional(),
  name: name.optional(),
  step: z.int().min(1).max(3).optional(),
  clear: z.boolean().optional(),
})
export const onboarding = z.strictObject({
  runnerId: z.uuid(),
  profile: key,
  fingerprint: key,
  name: name.optional(),
  policy: z.enum(['follow', 'fixed', 'auto']).optional(),
  model: modelName.optional(),
  makeDefault: z.boolean().optional(),
  consent: z.boolean().optional(),
  autoExecute: z.strictObject({ projectId: z.uuid(), includePending: z.boolean() }).optional(),
  background: z.boolean().optional(),
  dailyRuns: z.int().positive().max(100000).optional(),
  ...mapping,
})
export const decision = z.strictObject({
  action: z.enum(['approve', 'deny']),
  grants: z
    .array(z.enum(['device', 'account', 'project']))
    .min(1)
    .max(3)
    .optional(),
})
export const deviceChange = z.strictObject({
  action: z.enum(['rotate', 'revoke', 'pause', 'resume', 'scan', 'rename']),
  minutes,
  name: name.optional(),
})
export const repositoryAlias = key
export const withdrawal = z.strictObject({ revoke: z.enum(['device', 'account', 'project', 'background']) })
