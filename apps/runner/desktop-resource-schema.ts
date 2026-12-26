import { z } from 'zod'

const clock = '(?:[01]\\d|2[0-3]):[0-5]\\d'
const windowPattern = new RegExp(`^([1-7]+) (${clock})-(${clock})$`)
export const schedule = z.strictObject({
  zone: z
    .string()
    .max(64)
    .refine((zone) => zone === 'UTC' || Intl.supportedValuesOf('timeZone').includes(zone)),
  windows: z
    .array(
      z
        .string()
        .max(19)
        .refine((line) => {
          const m = windowPattern.exec(line)
          return m && m[2] !== m[3]
        }),
    )
    .max(32),
  excluded: z.array(z.iso.date()).max(366),
  strict: z.boolean(),
  acOnly: z.boolean(),
})

const time = z.string().regex(new RegExp(`^${clock}$`))
export const quietHours = z
  .strictObject({ from: time, to: time })
  .refine((v) => v.from !== v.to)
  .nullable()
export const resourceStatus = z.strictObject({
  schedule,
  until: z.int().nonnegative(),
  quiet: quietHours,
  muteUntil: z.int().nonnegative(),
  muted: z.boolean(),
  level: z.int().min(0).max(2),
  reading: z
    .strictObject({
      battery: z.int().min(0).max(100).nullable(),
      load: z.int().nonnegative(),
      diskMiB: z.int(),
      memory: z.literal([1, 2, 4]),
    })
    .nullable(),
  reasons: z
    .array(z.enum(['schedule', 'monitor', 'critical', 'pressure', 'focus', 'acOnly', 'save', 'low', 'heavy']))
    .max(9),
  background: z.boolean(),
  foreground: z.boolean(),
  continue: z.boolean(),
  rssMiB: z.int().nonnegative(),
})
export type Status = z.infer<typeof resourceStatus>
