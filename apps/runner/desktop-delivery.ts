import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { chatResultSchema } from '../../packages/operations/chat.ts'

const envelope = z.strictObject({ result: chatResultSchema, epoch: z.uuid(), approval: z.uuid(), expires: z.int() })
export function deliveryKey(credential: string, ref: string) {
  return Buffer.from(hkdfSync('sha256', credential, ref, 'koi desktop result v1', 32))
}
export function sealDelivery(key: Buffer, input: z.infer<typeof envelope>) {
  const data = envelope.parse(input)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(data.result.id))
  const body = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body])
}
export function openDelivery(key: Buffer, row: { id: string; body: Uint8Array }) {
  const { body, id } = row
  const cipher = createDecipheriv('aes-256-gcm', key, body.subarray(0, 12))
  cipher.setAAD(Buffer.from(id))
  cipher.setAuthTag(body.subarray(12, 28))
  const bytes = Buffer.concat([cipher.update(body.subarray(28)), cipher.final()])
  const data = envelope.parse(JSON.parse(bytes.toString()))
  if (data.result.id !== id) throw Error('STALE_RESULT')
  return data
}
