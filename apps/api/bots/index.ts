import { register as activity } from './activity/index.ts'
import { register as memory } from './memory/index.ts'
import { register as chat } from './chat/index.ts'
import { register as dispatch } from './dispatch/index.ts'
import { register as delivery } from './delivery/index.ts'
import { register as routing } from './routing/index.ts'
import { register as home } from './home/index.ts'
import { pending } from './pending.ts'
import { z } from 'zod'
import { fail, type Register } from '../core.ts'
import { grant } from '../routes.ts'
import { bot, profiles } from './access.ts'
import { changeBot, createBot, handle } from './identity.ts'

export function register(add: Register) {
  add('GET', '/pending', pending)
  activity(add)
  memory(add)
  chat(add)
  dispatch(add)
  delivery(add)
  routing(add)
  home(add)
  add('GET', '/members', async (c) => {
    const { rows: items } = await c.db.query(
      `select m.actor_id as id,name,type,role,status,capabilities,capacity,h.username from members m left join actor_handles h on h.actor_id=m.actor_id and h.protected_until is null where type='human' or (type='bot' and m.actor_id in (select actor_id from bots where kind='ordinary')) order by m.created_at`,
    )
    return { items, total: items.length }
  })
  add('PATCH', '/profile/username', async (c) => {
    if (c.actor.type !== 'human') fail(403, 'HUMAN_ONLY')
    const username = await handle(c, c.actor.id, c.body.username)
    await c.event('username.changed')
    return { id: c.actor.id, username }
  })
  add('GET', '/bots', async (c) => {
    const { rows: items } = await c.db.query(`${profiles} order by m.created_at,b.actor_id`)
    return { items, total: items.length }
  })
  add('POST', '/bots', (c) => createBot(c, c.body), 'admin')
  add('GET', '/bots/:id', (c) => bot(c, c.params.id!))
  add('PATCH', '/bots/:id', changeBot)
  for (const method of ['POST', 'DELETE'] as const)
    add(
      method,
      '/bots/:id/token',
      async (c) => {
        const id = z.uuid().parse(c.params.id)
        await c.db.query('select from bots where actor_id=$1 for update', [id])
        const b = await bot(c, id, 'manage')
        if (b.kind !== 'ordinary' || b.state !== 'active' || b.role === 'none') fail(403, 'BOT_UNAVAILABLE')
        await c.db.query('delete from credentials where actor_id=$1 and space_id=tenant()', [id])
        if (method === 'POST') return grant(c, id)
        await c.event('credential.revoked', null, { botId: id })
        return { ok: true }
      },
      'admin',
    )
}
