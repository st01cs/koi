import { z } from 'zod'
export * from './upgrade.ts'
export * from './bots.ts'
export const product = { name: 'koi', api: '/api/v1', apiV2: '/api/v2' }
export const actorSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  type: z.enum(['human', 'agent', 'bot']),
  role: z.string(),
  capabilities: z.array(z.string()),
  status: z.string(),
})
export type Actor = z.infer<typeof actorSchema>
export type Workspace = { botModel?: boolean; id: string; name: string; role: string }
export type Me = { actor: Actor; workspace: Workspace | null; workspaces: Workspace[] }
export type Project = {
  id: string
  name: string
  key: string
  statuses: string[]
  transitions: Record<string, string[]>
}
export const issueSchema = z.object({
  id: z.uuid(),
  key: z.string(),
  projectId: z.uuid(),
  title: z.string(),
  description: z.string(),
  descriptionDoc: z.object({ version: z.literal(1), doc: z.record(z.string(), z.unknown()) }).nullish(),
  type: z.string(),
  status: z.string(),
  priority: z.string(),
  assigneeId: z.uuid().nullable(),
  assignment: z.enum(['unassigned', 'pending', 'accepted']),
  revision: z.number(),
  version: z.number(),
  parentId: z.uuid().nullable(),
  labels: z.array(z.string()),
  blockedBy: z.array(z.uuid()),
  sprintId: z.uuid().nullable(),
  rank: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
  criteria: z.array(z.string()),
  fields: z.record(z.string(), z.unknown()),
  ready: z.boolean(),
})
export type Issue = z.infer<typeof issueSchema>
export type RecordItem = {
  managedActor?: string | null
  id: string
  kind: string
  issueId: string | null
  projectId?: string | null
  actorId: string
  data: Record<string, unknown>
  createdAt: string
  updatedAt: string
}
export type Run = {
  id: string
  issueId: string
  actorId: string
  status: string
  leaseUntil: string
  revision: number
  createdAt: string
  updatedAt: string
  data?: Record<string, unknown>
}
export type Page<T> = { items: T[]; total: number }
