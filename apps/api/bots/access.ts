import { z } from 'zod'
import { fail, type Context } from '../core.ts'
import type { Bot } from '../../../packages/contracts/index.ts'

export const profiles = `select b.actor_id as id,m.name,b.username,b.description,b.template,b.state,b.kind,b.version,m.role,b.maintainer_ids as "maintainerIds"
  from bots b join members m using (workspace_id,actor_id) where b.kind='ordinary'`

export async function bot(c: Context, id: string, access: 'read' | 'manage' | 'self' = 'read'): Promise<Bot> {
  const row = (await c.db.query<Bot>(`${profiles} and b.actor_id=$1`, [z.uuid().parse(id)])).rows[0]
  if (!row) fail(404, 'BOT_NOT_FOUND')
  if (access === 'manage' && (c.actor.type !== 'human' || !(c.admin || row.maintainerIds.includes(c.actor.id))))
    fail(403, 'BOT_MANAGEMENT_DENIED')
  if (access === 'self' && (c.actor.type !== 'bot' || c.actor.id !== row.id || row.state !== 'active'))
    fail(403, 'BOT_SELF_REQUIRED')
  return row
}
