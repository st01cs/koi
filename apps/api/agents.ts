import { z } from 'zod'
import { camel, fail, type Context, type Register } from './core.ts'
export async function registerProfile(c: Context, id: string, name: string) {
  const maintainers = [c.actor.id]
  if (c.actor.type === 'agent') {
    const recovery = (
      await c.db.query(
        `select actor_id from members where role='admin' and type='human' and status='active' order by created_at limit 1`,
      )
    ).rows[0]
    if (!recovery) fail(409, 'RECOVERY_REQUIRED')
    maintainers.push(recovery.actor_id)
  }
  await c.db.query('insert into agent_profiles(id,name,description,maintainer_ids) values($1,$2,$3,$4)', [
    id,
    name,
    z
      .string()
      .max(8000)
      .parse(c.body.description ?? ''),
    maintainers,
  ])
}
export function register(add: Register) {
  add('GET', '/identities', async (c) => {
    const { rows } = await c.db.query(
      'select * from agent_profiles where principal()=any(maintainer_ids) order by name',
    )
    return { items: rows.map(camel), total: rows.length }
  })
  add('PATCH', '/identities/:id', async (c) => {
    const input = z
      .strictObject({
        name: z.string().trim().min(1).max(140).optional(),
        description: z.string().max(8000).optional(),
        state: z.enum(['active', 'suspended', 'archived']).optional(),
        addMaintainer: z.uuid().optional(),
        removeMaintainer: z.uuid().optional(),
      })
      .parse(c.body)
    const row = (
      await c.db.query('select * from agent_profiles where id=$1 and principal()=any(maintainer_ids) for update', [
        c.params.id,
      ])
    ).rows[0]
    if (!row) fail(403, 'MAINTAINER_ONLY')
    if (row.state === 'archived') fail(409, 'ARCHIVED')
    const ids = new Set<string>(row.maintainer_ids)
    if (input.addMaintainer) {
      if (
        !(
          await c.db.query(`select from members where actor_id=$1 and status='active' and actor_id<>$2`, [
            input.addMaintainer,
            row.id,
          ])
        ).rowCount
      )
        fail(400, 'INVALID_MAINTAINER')
      ids.add(input.addMaintainer)
    }
    if (input.removeMaintainer) ids.delete(input.removeMaintainer)
    if (!(await c.db.query('select from "user" where id::uuid=any($1::uuid[])', [[...ids]])).rowCount)
      fail(409, 'RECOVERY_REQUIRED')
    if (!ids.has(c.actor.id)) fail(409, 'TRANSFER_REQUIRED', '另一名维护者须确认移交')
    const next = (
      await c.db.query(
        'update agent_profiles set name=$2,description=$3,state=$4,maintainer_ids=$5 where id=$1 returning *',
        [row.id, input.name ?? row.name, input.description ?? row.description, input.state ?? row.state, [...ids]],
      )
    ).rows[0]
    await c.event('identity.updated', null, {
      actorId: row.id,
      state: next.state,
      addMaintainer: input.addMaintainer,
      removeMaintainer: input.removeMaintainer,
    })
    return camel(next)
  })
}
