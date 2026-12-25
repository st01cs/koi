import { z } from 'zod'
export const limit = 128 * 1024
export const command = z.enum(['status', 'pause', 'resume', 'emergency-stop', 'recover', 'tools', 'doctor', 'logs'])
export type Command = z.infer<typeof command>
export const envelope = z.object({ version: z.int(), id: z.uuid(), command: z.string() })
export const snapshot = z.object({
  pid: z.int().positive(),
  paused: z.boolean(),
  mode: z.enum(['ready', 'paused', 'stopped']).optional(),
  pending: z.int().nonnegative().optional(),
  spaces: z.array(z.object({ alias: z.string(), purpose: z.enum(['personal', 'shared']) })).optional(),
  history: z.array(z.object({ id: z.uuid(), started: z.int(), state: z.string() })).optional(),
  tools: z.array(z.object({ name: z.string(), path: z.string(), fingerprint: z.string() })).optional(),
  events: z
    .array(z.object({ at: z.iso.datetime(), action: z.enum(['started', 'pause', 'resume', 'emergency-stop']) }))
    .optional(),
  diagnostics: z
    .object({
      platform: z.string(),
      architecture: z.string(),
      node: z.string(),
      uptimeSeconds: z.int(),
      rssBytes: z.int(),
    })
    .optional(),
})
export type Snapshot = z.infer<typeof snapshot>
const header = envelope.pick({ id: true }).extend({ version: z.literal(1) })
export const reply = z.union([
  header.extend({ result: snapshot }),
  header.extend({ error: z.enum(['VERSION', 'COMMAND', 'FAILED']) }),
])
