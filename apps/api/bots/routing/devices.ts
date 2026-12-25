import { createHash, randomBytes } from 'node:crypto'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { deviceRegistration, deviceChange, pair, report } from '../../../../packages/operations/routing.ts'
import { fail, type Register, type Context } from '../../core.ts'

import { bindingAllowed } from './scope.ts'
import { human, pauseUntil } from './access.ts'
import { devices, assignments } from './inventory.ts'
import { finishDraining } from './lifecycle.ts'
import { reportChat } from '../chat/queue/index.ts'
export const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const secret = () => randomBytes(32).toString('base64url')

// Authenticate with device proof, never a business credential.
export async function device(
  db: PoolClient,
  workspace: unknown,
  id: string,
  action: 'pair' | 'report' | 'renew',
  body: unknown,
) {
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
  if (action === 'renew') {
    const proof = report.shape.credential
    const { credential, nextCredential } = z.strictObject({ credential: proof, nextCredential: proof }).parse(body)
    if (credential === nextCredential) fail(422, 'NEW_CREDENTIAL_REQUIRED')
    const row = (
      await db.query(
        `update routing_devices set credential_digest=$3,valid_until=now()+interval '30 days'
      where id=$1 and credential_digest=$2 and valid_until>clock_timestamp() and not revoked returning valid_until as "validUntil"`,
        [id, digest(credential), digest(nextCredential)],
      )
    ).rows[0]
    if (!row) fail(403, 'DEVICE_DENIED')
    return { runnerId: id, validUntil: row.validUntil }
  }
  const { credential, chatResult, ...environment } = report.parse(body)
  if (environment.scannedAt) {
    const age = Date.now() - Date.parse(environment.scannedAt)
    if (age > 7 * 86400000 || age < -120000) {
      environment.profiles = []
      environment.repositories = []
      environment.approvedAgents = []
      environment.backgroundAgents = []
      environment.approved = []
      environment.accepting = false
    }
  }
  const keys = environment.profiles?.map((p) => p.key) ?? []
  if (new Set(keys).size !== keys.length) fail(422, 'DUPLICATE_PROFILE')
  const row = (
    await db.query(
      `update routing_devices set report=$3,last_seen=clock_timestamp(),
      scan_requested_at=case when scan_requested_at is not null and report->>'scannedAt' is not distinct from ($3::jsonb)->>'scannedAt' then scan_requested_at end
    where id=$1 and credential_digest=$2 and valid_until>clock_timestamp() and not revoked returning last_seen as "lastSeen",coalesce(paused_until>now(),false) paused,scan_requested_at is not null as "scanRequested"`,
      [id, digest(credential), environment],
    )
  ).rows[0]
  if (!row) fail(403, 'DEVICE_DENIED')
  const chat = await reportChat(db, id, chatResult)
  await finishDraining(db, id)
  // Avoid polling one idle project per heartbeat. This hint never replaces lease authorization.
  const pendingBindings: string[] = []
  if (environment.accepting && !row.paused && environment.approved.length) {
    const pending = await db.query<{ id: string }>(
      `select distinct b.id from routing_bindings b join bot_dispatches j on j.binding_id=b.id
       join routing_devices d on d.id=b.runner_id join agent_placements p on p.agent_id=b.agent_id and p.bot_id=b.bot_id
       where b.runner_id=$1 and ${bindingAllowed} and b.id=any($2::uuid[]) and b.state='active' and b.valid_until>now()
         and j.binding_generation=b.generation and j.expires_at>now()
         and (j.assignment_wake_id is null or exists(select from activity_wakes w where w.id=j.assignment_wake_id and w.state='ready'))`,
      [id, environment.approved],
    )
    for (const binding of pending.rows) pendingBindings.push(binding.id)
  }
  return {
    pendingBindings,
    runnerId: id,
    ...row,
    accepting: environment.accepting && !row.paused,
    ...(await assignments(db, id)),
    chat,
  }
}

export function humanAdmin(c: Context) {
  if (!c.admin || c.actor.type !== 'human') fail(403, 'HUMAN_ADMIN_REQUIRED')
}
export function registerDevices(add: Register) {
  add('GET', '/devices', async (c) => {
    human(c)
    const items = await devices(c)
    return { items, total: items.length }
  })
  add('POST', '/devices', async (c) => {
    human(c)
    const { name, purpose, trust, slots } = deviceRegistration.parse(c.body)
    if (!c.admin && (purpose !== 'personal' || trust > 1 || slots > 1)) fail(403, 'DEVICE_POLICY_DENIED')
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
    human(c)
    const id = z.uuid().parse(c.params.id)
    const { action, minutes, name } = deviceChange.parse(c.body)
    if (action !== 'revoke' && action !== 'rotate') {
      if (action === 'rename' && !name) fail(422, 'NAME_REQUIRED')
      const changed = (
        await c.db.query(
          `update routing_devices set paused_until=case when $2='pause' then $3 when $2='resume' then null else paused_until end,
        scan_requested_at=case when $2='scan' then clock_timestamp() else scan_requested_at end,
        name=case when $2='rename' then $4 else name end
        where id=$1 and not revoked and (owner_id=principal() or ($2='scan' and purpose='shared') or ($5 and $2 in ('pause','resume')))
        returning id,name,coalesce(paused_until>now(),false) paused,paused_until as "pausedUntil",scan_requested_at is not null as "scanRequested",last_seen as "lastSeen"`,
          [id, action, pauseUntil(minutes), name, c.admin],
        )
      ).rows[0]
      if (!changed) fail(404, 'DEVICE_NOT_FOUND')
      if (action === 'scan' && (!changed.lastSeen || Date.now() - changed.lastSeen.getTime() > 120000))
        fail(409, 'DEVICE_OFFLINE')
      await c.event('device.' + action, null, { runnerId: id, minutes })
      return changed
    }
    const pairCode = action === 'rotate' ? secret() : null
    const row = (
      await c.db.query(
        `update routing_devices set generation=generation+1,credential_digest=null,report=null,last_seen=null,valid_until=null,
      revoked=$2::text is null,pair_digest=$2,pair_until=case when $2::text is not null then now()+interval '10 minutes' end
      where id=$1 and (owner_id=principal() or $3) and not revoked returning id,revoked,pair_until as "pairUntil"`,
        [id, pairCode && digest(pairCode), c.admin && action === 'revoke'],
      )
    ).rows[0]
    if (!row) fail(404, 'DEVICE_NOT_FOUND')
    await c.event('device.' + action, null, { runnerId: id })
    return { ...row, ...(pairCode && { pairCode }) }
  })
  for (const action of ['pair', 'report', 'renew'] as const)
    add('POST', `/devices/:id/${action}`, (c) => device(c.db, c.workspace.id, c.params.id!, action, c.body))
}
