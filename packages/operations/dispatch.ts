import { z } from 'zod'
import type { AddOperation } from './index.ts'
export function registerDispatch(add: AddOperation) {
  const ref = z.string().min(1)
  add(
    'work dispatch',
    'Authorize one device lease / 授权一次设备接单',
    'POST',
    '/issues/:ref/dispatch',
    {
      ref,
      bindingId: z.uuid(),
      version: z.int().positive(),
      manual: z.boolean().optional(),
      acceptPending: z.boolean().optional(),
    },
    'extended',
  )
  add(
    'work withdraw',
    'Withdraw a queued dispatch / 撤销待执行授权',
    'DELETE',
    '/issues/:ref/dispatch',
    { ref },
    'extended',
  )
}
