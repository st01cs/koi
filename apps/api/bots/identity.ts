import { z } from 'zod'
import { fail, type Context } from '../core.ts'
import { cloneHome } from './home/index.ts'
import { bot } from './access.ts'
import { botSchema, type Bot } from '../../../packages/contracts/index.ts'

const username = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9_-]{2,32}$/)
const reserved = new Set(['system', 'admin', 'bots', 'everyone', 'automation', 'here', 'all', 'koi', 'support'])
const profile = {
  name: z.string().trim().min(1).max(140),
  username,
  description: z.string().max(4000),
  maintainerIds: z.array(z.uuid()).max(50),
}
const create = z.strictObject({
  ...profile,
  description: profile.description.optional(),
  maintainerIds: profile.maintainerIds.optional(),
  template: z.string().trim().min(1).max(64).optional(),
  state: z.enum(['draft', 'active']).default('draft'),
  cloneFrom: z.uuid().optional(),
})
const update = z
  .strictObject({ ...profile, role: z.enum(['none', 'member', 'viewer']), state: botSchema.shape.state })
  .partial()
  .extend({ version: z.int().positive() })

async function owners(c: Context, ids: string[]) {
  const rows = await c.db.query(
    `select actor_id from members where actor_id=any($1) and type='human' and status='active' and role in ('member','admin') order by actor_id for share`,
    [ids],
  )
  if (!ids.length || rows.rowCount !== ids.length) fail(422, 'ACTIVE_MAINTAINER_REQUIRED')
}
export async function handle(c: Context, id: string, value: unknown) {
  const name = username.parse(value)
  if (reserved.has(name)) fail(422, 'USERNAME_RESERVED')
  await c.db.query(`select from members where actor_id=$1 for update`, [id])
  await c.db.query(
    `update actor_handles set protected_until=now()+interval '90 days' where actor_id=$1 and protected_until is null and username<>$2`,
    [id, name],
  )
  const saved = await c.db.query(
    `insert into actor_handles(username,actor_id) values ($1,$2) on conflict(workspace_id,username) do update set actor_id=excluded.actor_id,protected_until=null where actor_handles.actor_id=excluded.actor_id or actor_handles.protected_until<=now()`,
    [name, id],
  )
  if (!saved.rowCount) fail(409, 'USERNAME_UNAVAILABLE')
  return name
}
export async function createBot(c: Context, input: unknown): Promise<Bot> {
  if (c.actor.type !== 'human' || !c.admin) fail(403, 'HUMAN_ADMIN_REQUIRED')
  const data = create.parse(input)
  const maintainers = data.maintainerIds ?? [c.actor.id]
  await owners(c, maintainers)
  const original = data.cloneFrom ? await bot(c, data.cloneFrom, 'manage') : undefined
  const { actor_id: id } = (
    await c.db.query(`insert into members(type,name,role,status) values('bot',$1,'member',$2) returning actor_id`, [
      data.name,
      data.state === 'active' ? 'active' : 'suspended',
    ])
  ).rows[0]
  const name = await handle(c, id, data.username)
  await c.db.query(
    `insert into bots(actor_id,username,description,template,maintainer_ids,state) values ($1,$2,$3,$4,$5,$6)`,
    [
      id,
      name,
      data.description ?? original?.description ?? '',
      data.template ?? original?.template ?? 'blank',
      maintainers,
      data.state,
    ],
  )
  if (original) await cloneHome(c, original.id, id)
  await c.event('bot.created', null, { botId: id, state: data.state, cloneFrom: original?.id })
  return bot(c, id)
}
export async function changeBot(c: Context) {
  const data = update.parse(c.body)
  const id = z.uuid().parse(c.params.id)
  await c.db.query(`select from bots where actor_id=$1 for update`, [id])
  const before = await bot(c, id, 'manage')
  if (before.version !== data.version) fail(409, 'BOT_VERSION_CONFLICT')
  if (!c.admin && (data.role || data.maintainerIds || data.state)) fail(403, 'HUMAN_ADMIN_REQUIRED')
  const next = { ...before, ...data, maintainerIds: data.maintainerIds ?? before.maintainerIds }
  if (
    (next.state === 'draft' && before.state !== 'draft') ||
    (before.state === 'archived' && next.state !== 'suspended')
  )
    fail(409, 'INVALID_BOT_TRANSITION')
  await owners(c, next.maintainerIds)
  await c.db.query('select from members where actor_id=$1 for update', [id])
  if (next.state === 'archived' && (await c.db.query('select bot_responsibilities($1) as busy', [id])).rows[0].busy)
    fail(409, 'BOT_HAS_RESPONSIBILITIES')
  if (next.username !== before.username) await handle(c, id, next.username)
  await c.db.query(`update members set name=$2,role=$3,status=$4,updated_at=now() where actor_id=$1`, [
    id,
    next.name,
    next.role,
    next.state === 'active' ? 'active' : 'suspended',
  ])
  await c.db.query(
    `update bots set username=$2,description=$3,maintainer_ids=$4,state=$5,version=version+1 where actor_id=$1`,
    [id, next.username, next.description, next.maintainerIds, next.state],
  )
  await c.event('bot.updated', null, {
    botId: id,
    version: before.version + 1,
    changed: Object.keys(data),
    from: before.state,
    state: next.state,
    role: next.role,
  })
  return bot(c, id)
}
