import { z } from 'zod'
export const limit = 128 * 1024
export const command = z.enum([
  'status',
  'pause',
  'resume',
  'emergency-stop',
  'recover',
  'tools',
  'doctor',
  'logs',
  'workspace',
  'pair',
  'runtime',
  'resources',
  'distribution',
  'lifecycle',
  'drain',
  'navigate',
])
export const navigation = z.union([
  z.strictObject({ page: z.literal('history'), run: z.uuid() }),
  z.strictObject({
    page: z.literal('spaces'),
    server: z
      .url()
      .max(2048)
      .refine((raw) => {
        const u = new URL(raw)
        return (
          !u.username &&
          !u.password &&
          !/[?#]/.test(raw) &&
          (u.protocol === 'https:' ||
            (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)))
        )
      }),
  }),
])
export type Command = z.infer<typeof command>
export const envelope = z.object({ version: z.int(), id: z.uuid(), command: z.string(), input: z.unknown().optional() })
export const auditEvent = z.strictObject({
  id: z.uuid(),
  at: z.iso.datetime(),
  source: z.enum(['service', 'cli', 'gui']),
  outcome: z.enum(['ok', 'failed']),
  action: z.enum([
    ...command.options,
    'started',
    'approve',
    'deny',
    'revoke',
    'cancel',
    'addAccount',
    'deleteAccount',
    'discardHeld',
    'connect',
    'disconnect',
    'rotate',
    'configure',
    'repair',
    'limit',
    'schedule',
    'focus',
    'mute',
    'quiet',
    'handoff',
    'cleanup',
    'export',
    'clone',
    'register',
  ]),
})
export const snapshot = z.object({
  buildId: z
    .string()
    .regex(/^[0-9a-f]{6}\.\d{6}$/)
    .optional(),
  data: z.unknown().optional(),
  lifecycle: z
    .object({
      appOnly: z.boolean().optional(),
      muted: z.boolean().optional(),
      accepting: z.boolean(),
      blocked: z.boolean(),
      draining: z.boolean(),
      step: z.int(),
      active: z.int().nonnegative(),
    })
    .optional(),
  pid: z.int().positive(),
  paused: z.boolean(),
  mode: z.enum(['ready', 'paused', 'stopped']).optional(),
  deliveries: z.int().nonnegative().optional(),
  pending: z.int().nonnegative().optional(),
  spaces: z
    .array(
      z.object({
        alias: z.string(),
        connected: z.boolean().optional(),
        identity: z.string().optional(),
        paused: z.boolean().optional(),
        purpose: z.enum(['personal', 'shared']),
      }),
    )
    .optional(),
  history: z.array(z.object({ id: z.uuid(), started: z.int(), state: z.string() })).optional(),
  tools: z.array(z.object({ name: z.string(), path: z.string(), fingerprint: z.string() })).optional(),
  events: z.array(auditEvent).optional(),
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
  header.extend({ error: z.enum(['VERSION', 'COMMAND', 'FAILED', 'DENIED', 'REPLAY', 'BUSY', 'MISSING']) }),
])

const count = z.int().nonnegative()
export const offlineReport = z.object({
  live: z.literal('unknown'),
  platform: z.enum(['darwin', 'linux', 'win32']),
  architecture: z.enum(['arm64', 'x64', 'ia32', 'arm']),
  index: z.strictObject({ connections: count, runs: count, unverified: count, deliveries: count }).nullable(),
  audit: z.strictObject({ events: count, failures: count }).nullable(),
})
