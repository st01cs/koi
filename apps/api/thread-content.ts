import { z } from 'zod'
import { type ContentOwner, readContent } from '../../modules/content/index.ts'
import { type Context, fail } from './core.ts'

export async function contentDetail(c: Context, owner: ContentOwner) {
  const revision = z.coerce.number().int().positive().max(2147483647).optional().parse(c.query.revision)
  const document = await readContent(c, owner, revision)
  if (!document) fail(404, 'CONTENT_NOT_FOUND')
  return document
}
