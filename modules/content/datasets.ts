import { z } from 'zod'
import type { VisualRow } from '../../packages/contracts/visual.ts'

const field = z
  .string()
  .min(1)
  .max(128)
  .refine((k) => !(k in Object.prototype))
export const transform = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('filter'), field, equals: z.union([z.string(), z.number(), z.boolean(), z.null()]) }),
  z.strictObject({ op: z.literal('bucket'), field, interval: z.enum(['day', 'week', 'month']) }),
  z.strictObject({
    op: z.literal('sort'),
    field,
    descending: z.boolean().default(false),
    top: z.int().positive().max(5000).optional(),
  }),
  z.strictObject({
    op: z.literal('group'),
    field,
    measure: field.optional(),
    aggregate: z.enum(['count', 'sum', 'mean', 'max', 'min', 'share']),
  }),
])
type Transform = z.infer<typeof transform>
function bucket(value: unknown, interval: string) {
  if (typeof value !== 'string') throw Error('date required')
  const d = new Date(value)
  if (interval === 'week') d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
  return d.toISOString().slice(0, interval === 'month' ? 7 : 10)
}
export function transformRows(input: VisualRow[], steps: Transform[]) {
  return steps.reduce((rows, s) => {
    const f = s.field
    if (rows.some((r) => !Object.hasOwn(r, f))) throw Error('missing field')
    switch (s.op) {
      case 'filter':
        return rows.filter((r) => r[f] === s.equals)
      case 'bucket':
        return rows.map((r) => ({ ...r, [f]: bucket(r[f], s.interval) }))
      case 'sort':
        return rows
          .toSorted((a, b) => {
            const x = a[f],
              y = b[f]
            return (
              (s.descending ? -1 : 1) *
              (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y)))
            )
          })
          .slice(0, s.top)
      case 'group': {
        if (f === 'value') throw Error('ambiguous group key')
        return Array.from(
          Map.groupBy(rows, (r) => r[f]!),
          ([group, items]) => {
            let value = items.length
            if (s.aggregate === 'share') value /= rows.length
            else if (s.aggregate !== 'count') {
              const nums = items.map((r) => {
                const n = r[s.measure ?? '']
                if (typeof n !== 'number') throw Error('numeric measure required')
                return n
              })
              value =
                s.aggregate === 'min'
                  ? Math.min(...nums)
                  : s.aggregate === 'max'
                    ? Math.max(...nums)
                    : nums.reduce((a, b) => a + b, 0) / (s.aggregate === 'mean' ? items.length : 1)
              if (!Number.isFinite(value)) throw Error('overflow')
            }
            return { [f]: group, value }
          },
        )
      }
      default:
        throw Error('unsupported transform')
    }
  }, input)
}
