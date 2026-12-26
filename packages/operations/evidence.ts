import { z } from 'zod'
import { unsafeHomeText } from './home.ts'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const label = z
  .string()
  .max(80)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/)
  .refine((value) => !unsafeHomeText(value))
const time = z.iso.datetime()

// Only inert task names and report fingerprints cross this boundary.
export const executionCheck = z
  .strictObject({
    index: z.int().nonnegative(),
    command: z.enum([
      'test',
      'check',
      'lint',
      'build',
      'typecheck',
      'pnpm test',
      'pnpm check',
      'pnpm lint',
      'pnpm typecheck',
      'pnpm build',
      'git diff --check',
    ]),
    environment: label,
    startedAt: time,
    finishedAt: time,
    beforeDigest: digest,
    afterDigest: digest,
    exitCode: z.int().min(0).max(255).nullable(),
    result: z.enum(['passed', 'failed', 'untested']),
    report: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    untested: z.array(label).max(50),
  })
  .refine((value) => Date.parse(value.startedAt) <= Date.parse(value.finishedAt))

export const independentCheck = executionCheck.safeExtend({
  protectedDigest: digest,
  submissionId: z.uuid(),
  version: z.int().positive(),
  revision: z.int().positive(),
  runId: z.uuid(),
})
export const checkHistory = z.array(
  executionCheck
    .safeExtend({
      source: z.enum(['executor', 'reviewer']),
      actorId: z.uuid(),
      outcome: z.enum(['passed', 'failed', 'pending']),
      reason: z.enum(['drift', 'version', 'self-report', 'incomplete', 'exit', 'failed', 'verified']),
    })
    .strip(),
)
export type ExecutionCheck = z.infer<typeof executionCheck>
export type CheckHistory = z.infer<typeof checkHistory>
