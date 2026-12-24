import { z } from 'zod'
import { fail, type Context } from '../../core.ts'
import { bot } from '../access.ts'
export async function manage(c: Context, write = true) {
  const id = z.uuid().parse(c.params.botId)
  if (write) await c.db.query('select from bots where actor_id=$1 for update', [id])
  const b = await bot(c, id, 'manage')
  if (b.kind !== 'ordinary' || b.state === 'archived') fail(403, 'BOT_UNAVAILABLE')
  return id
}
export function pauseUntil(minutes?: number) {
  return minutes ? new Date(Date.now() + minutes * 60000) : new Date('9999-12-31T00:00:00Z')
}
export function human(c: Context) {
  if (c.actor.type !== 'human') fail(403, 'HUMAN_REQUIRED')
}
