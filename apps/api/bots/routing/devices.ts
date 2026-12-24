import { createHash, randomBytes } from 'node:crypto'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { deviceRegistration, deviceChange, pair, report } from '../../../../packages/operations/routing.ts'
import { fail, type Register, type Context } from '../../core.ts'

export const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const secret = () => randomBytes(32).toString('base64url')

// Only these two exchanges authenticate with a device proof. Neither acquires a business principal.
export async function device(db: PoolClient, workspace: unknown, id: string, action: 'pair' | 'report', body: unknown) {
  await db.query(`select set_config('app.workspace_id',$1,true),set_config('app.actor_id','',true)`, [
    z.uuid().parse(workspace),
  ])
  z.uuid().parse(id)
  if (!(await db.query('select from spaces where id=tenant() and bot_model')).rowCount) fail(403, 'DEVICE_DENIED')
  if (action === 'pair') {
    const { pairCode } = pair.parse(body)
    const credential = secret()
    const row = (
      await db.query(
        `update routing_devices set pair_digest=null,pair_until=null,credential_digest=$3,valid_until=now()+interval '30 days'
      where id=$1 and pair_digest=$2 and pair_until>clock_timestamp() and not revoked returning valid_until as "validUntil"`,
        [id, digest(pairCode), digest(credential)],
      )
    ).rows[0]
    if (!row) fail(403, 'PAIR_DENIED')
    return { runnerId: id, credential, validUntil: row.validUntil }
  }
  const { credential, ...environment } = report.parse(body)
  const row = (
    await db.query(
      `update routing_devices set report=$3,last_seen=clock_timestamp()
    where id=$1 and credential_digest=$2 and valid_until>clock_timestamp() and not revoked returning last_seen as "lastSeen"`,
      [id, digest(credential), environment],
    )
  ).rows[0]
  if (!row) fail(403, 'DEVICE_DENIED')
  return { runnerId: id, lastSeen: row.lastSeen, accepting: environment.accepting }
}

export function humanAdmin(c: Context) {
  if (!c.admin || c.actor.type !== 'human') fail(403, 'HUMAN_ADMIN_REQUIRED')
}
export function registerDevices(add: Register) {
  add('GET', '/devices', async (c) => {
    humanAdmin(c)
    const { rows: items } =
      await c.db.query(`select id,name,purpose,trust,slots,revoked,valid_until as "validUntil",last_seen as "lastSeen",report,
      coalesce(valid_until>now() and not revoked,false) paired from routing_devices where owner_id=principal() order by id`)
    return { items, total: items.length }
  })
  add('POST', '/devices', async (c) => {
    humanAdmin(c)
    const { name, purpose, trust, slots } = deviceRegistration.parse(c.body)
    const pairCode = secret()
    const row = (
      await c.db.query(
        `insert into routing_devices(name,purpose,trust,slots,pair_digest,pair_until)
      values($1,$2,$3,$4,$5,now()+interval '10 minutes') returning id,pair_until as "pairUntil"`,
        [name, purpose, trust, slots, digest(pairCode)],
      )
    ).rows[0]
    await c.event('device.registered', null, { runnerId: row.id })
    return { ...row, pairCode }
  })
  add('PATCH', '/devices/:id', async (c) => {
    humanAdmin(c)
    const id = z.uuid().parse(c.params.id)
    const { action } = deviceChange.parse(c.body)
    const pairCode = action === 'rotate' ? secret() : null
    const row = (
      await c.db.query(
        `update routing_devices set generation=generation+1,credential_digest=null,report=null,last_seen=null,valid_until=null,
      revoked=$2::text is null,pair_digest=$2,pair_until=case when $2::text is not null then now()+interval '10 minutes' end
      where id=$1 and owner_id=principal() and not revoked returning id,revoked,pair_until as "pairUntil"`,
        [id, pairCode && digest(pairCode)],
      )
    ).rows[0]
    if (!row) fail(404, 'DEVICE_NOT_FOUND')
    await c.event('device.' + action, null, { runnerId: id })
    return { ...row, ...(pairCode && { pairCode }) }
  })
  for (const action of ['pair', 'report'] as const)
    add('POST', `/devices/:id/${action}`, (c) => device(c.db, c.workspace.id, c.params.id!, action, c.body))
}
