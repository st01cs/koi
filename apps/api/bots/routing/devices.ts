import { createHash, randomBytes } from 'node:crypto'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import {
  browserPair,
  browserRegistration,
  deviceChange,
  deviceRegistration,
  pair,
  report,
} from '../../../../packages/operations/routing.ts'
import { type Context, fail, type Register } from '../../core.ts'
import { jobStatusSql, reportChat } from '../chat/queue/index.ts'
import { human, pauseUntil } from './access.ts'
import { assignments, devices } from './inventory.ts'
import { finishDraining } from './lifecycle.ts'
import { dispatchAllowed } from './scope.ts'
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
    const request = z
      .union([browserPair, pair.extend({ purpose: z.enum(['personal', 'shared']).optional() })])
      .parse(body)
    // The Web sees only H(H(verifier)). Review and cancellation cannot mint credentials.
    if ('reviewProof' in request) {
      const args = [id, 'browser:' + digest(request.reviewProof)]
      if (request.step === 'cancel') {
        const result = await db.query(
          `update routing_devices set revoked=true,pair_digest=null,pair_until=null
          where id=$1 and pair_digest=$2 and not revoked`,
          args,
        )
        if (!result.rowCount) fail(403, 'PAIR_DENIED')
        return { runnerId: id, cancelled: true }
      }
      const row = (
        await db.query(
          `select d.name as alias,d.purpose,d.owner_id as "ownerId",m.name as "ownerName",
        s.name as "workspaceName",d.pair_until as "pairUntil" from routing_devices d
        join spaces s on s.id=d.workspace_id join members m on m.actor_id=d.owner_id and m.workspace_id=d.workspace_id
        where d.id=$1 and d.pair_digest=$2 and d.pair_until>clock_timestamp() and not d.revoked
        and m.status='active' and m.role in ('admin','member')`,
          args,
        )
      ).rows[0]
      if (!row) fail(403, 'PAIR_DENIED')
      return { runnerId: id, ...row }
    }
    const browser = 'verifier' in request ? request : null
    const hash = 'pairCode' in request ? digest(request.pairCode) : 'browser:' + digest(digest(request.verifier))
    const credential = secret()
    const row = (
      await db.query(
        `update routing_devices d set pair_digest=null,pair_until=null,credential_digest=$3,valid_until=now()+interval '30 days'
      where id=$1 and pair_digest=$2 and pair_until>clock_timestamp() and not revoked
      and ($4::text is null or purpose::text=$4)
      and ($5::uuid is null or (owner_id=$5 and name=$6 and exists(select from members m where m.actor_id=d.owner_id
        and m.workspace_id=d.workspace_id and m.status='active' and m.role in ('admin','member'))))
      returning valid_until as "validUntil", owner_id as "ownerId", purpose`,
        [id, hash, digest(credential), request.purpose ?? null, browser?.ownerId ?? null, browser?.alias ?? null],
      )
    ).rows[0]
    if (!row) fail(403, 'PAIR_DENIED')
    return { runnerId: id, credential, ...row }
  }
  if (action === 'renew') {
    const proof = report.shape.credential
    const disconnect = z.strictObject({ credential: proof, disconnect: z.literal(true) }).safeParse(body)
    if (disconnect.success) {
      const result = await db.query(
        `update routing_devices set generation=generation+1,credential_digest=null,valid_until=null,report=null,last_seen=null
         where id=$1 and credential_digest=$2 and valid_until>clock_timestamp() and not revoked`,
        [id, digest(disconnect.data.credential)],
      )
      if (!result.rowCount) fail(403, 'DEVICE_DENIED')
      return { runnerId: id, disconnected: true }
    }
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
      environment.backgroundBlocks = []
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
    where id=$1 and credential_digest=$2 and valid_until>clock_timestamp() and not revoked returning old.report->'repositories' as aliases,old.report->'approved' as grants, last_seen as "lastSeen",coalesce(paused_until>now(),false) paused,scan_requested_at is not null as "scanRequested"`,
      [id, digest(credential), environment],
    )
  ).rows[0]
  if (!row) fail(403, 'DEVICE_DENIED')
  const withdrawnAliases = row.aliases?.filter((alias: string) => !environment.repositories?.includes(alias)) ?? []
  const approved = new Set(environment.approved)
  const withdrawnApprovals = environment.paused
    ? []
    : (row.grants?.filter((binding: string) => !approved.has(binding)) ?? [])
  if (withdrawnAliases.length || withdrawnApprovals.length)
    await db.query(
      `update routing_bindings set generation=generation+1 where runner_id=$1 and state<>'revoked'
         and repository is not null and (repository=any($2) or id=any($3::uuid[]))`,
      [id, withdrawnAliases, withdrawnApprovals],
    )
  const chat = await reportChat(db, id, chatResult)
  const chatReceipt = chatResult
    ? (
        await db.query<{ id: string; status: string }>(
          `select j.id,${jobStatusSql} as status from chat_jobs j where j.runner_id=$1 and j.id=$2 and (${jobStatusSql}) in ('passed','failed','expired')`,
          [id, chatResult.id],
        )
      ).rows[0]
    : undefined
  await finishDraining(db, id)
  // Avoid polling one idle project per heartbeat. This hint never replaces lease authorization.
  const pendingBindings: string[] = []
  if (environment.accepting && !row.paused && environment.approved.length) {
    const pending = await db.query<{ id: string }>(
      `select distinct b.id from routing_bindings b join bot_dispatches j on j.binding_id=b.id
       join routing_devices d on d.id=b.runner_id join agent_placements p on p.agent_id=b.agent_id and p.bot_id=b.bot_id
       where b.runner_id=$1 and ${dispatchAllowed} and b.id=any($2::uuid[]) and b.state='active' and b.valid_until>now()
         and j.binding_generation=b.generation and j.expires_at>now()
         and (j.assignment_wake_id is null or exists(select from activity_wakes w where w.id=j.assignment_wake_id and w.state='ready'))`,
      [id, environment.approved],
    )
    for (const binding of pending.rows) pendingBindings.push(binding.id)
  }
  return {
    ...(chatReceipt && { chatReceipt }),
    supportsBackgroundBlocks: true,
    pendingBindings,
    runnerId: id,
    lastSeen: row.lastSeen,
    paused: row.paused,
    scanRequested: row.scanRequested,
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
    const registration = z.union([browserRegistration, deviceRegistration]).parse(c.body)
    const { name, purpose, trust, slots } = registration
    if (!c.admin && (purpose !== 'personal' || trust > 1 || slots > 1)) fail(403, 'DEVICE_POLICY_DENIED')
    const pairCode = 'browserChallenge' in registration ? null : secret()
    const hash = 'browserChallenge' in registration ? 'browser:' + registration.browserChallenge : digest(pairCode!)
    const row = (
      await c.db.query(
        `insert into routing_devices(name,purpose,trust,slots,pair_digest,pair_until)
      values($1,$2,$3,$4,$5,now()+interval '10 minutes') returning id,pair_until as "pairUntil"`,
        [name, purpose, trust, slots, hash],
      )
    ).rows[0]
    await c.event('device.registered', null, { runnerId: row.id, browser: !pairCode })
    return pairCode ? { ...row, pairCode } : row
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
