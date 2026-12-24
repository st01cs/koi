import { z } from 'zod'
export const botSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  username: z.string(),
  state: z.enum(['draft', 'active', 'suspended', 'archived']),
  role: z.string(),
  maintainerIds: z.array(z.uuid()),
  description: z.string(),
  version: z.int().positive(),
  kind: z.enum(['ordinary', 'automation']),
  template: z.string(),
})
export type Bot = z.infer<typeof botSchema>
export type Pending = {
  id: string
  kind: string
  title: string
  status: string
  actorId: string
  ownerId: string
  source: string
  issueId?: string
  botId?: string
  projectId?: string
  createdAt: string
  actions: string[]
  risk?: string
  reason?: string
  expiresAt?: string
  version?: number
}

export const automationAction = z.enum([
  'notify',
  'wake',
  'assign',
  'review',
  'comment',
  'priority',
  'transition',
  'title',
])
export type AutomationAction = z.infer<typeof automationAction>
export const automationPermissions = z.strictObject({
  projectId: z.uuid(),
  version: z.int().nonnegative(),
  allowed: z.array(automationAction).max(automationAction.options.length),
  reason: z.string().trim().min(1).max(512),
})
export type AutomationSettings = Omit<z.infer<typeof automationPermissions>, 'reason'> & {
  bot: Pick<Bot, 'id' | 'username' | 'name' | 'role'> & { kind: 'automation' }
  projectAccess: boolean
}
