import { createHash, randomUUID } from 'node:crypto'
import { manifest } from '../../apps/api/bots/memory/index.ts'
import { reserve, revalidate } from '../../apps/api/bots/routing/index.ts'
import { type Context, camel, fail, type Json } from '../../apps/api/core.ts'
import { read } from '../../apps/api/storage.ts'
import type { Issue, Run } from '../../packages/contracts/index.ts'
import { continuation, portable, switchPlan } from '../../packages/operations/delivery.ts'
import { instructions, homeAccess, unsafeHomeText } from '../../packages/operations/home.ts'
import { changeRecord, lockedRecord, parse, uuid } from './common.ts'

function safePayload(c: Context) {
  const { credential, ...fields } = c.body
  const content = JSON.stringify(fields)
  if (
    unsafeHomeText(content) ||
    (typeof credential === 'string' && credential.length >= 32 && content.includes(credential))
  )
    fail(400, 'SENSITIVE_INPUT')
}

export async function controlLock(c: Context, exclusive = false) {
  const lock = exclusive ? 'pg_advisory_xact_lock' : 'pg_advisory_xact_lock_shared'
  await c.db.query(`select ${lock}(hashtextextended(tenant()::text,4))`)
}
async function checkStops(c: Context, issue: Issue, data: Json, run?: Run) {
  const targets = {
    workspace: c.workspace.id,
    project: issue.projectId,
    bot: c.actor.id,
    agent: data.agentId,
    binding: data.bindingId,
    device: data.runnerId,
    activity: data.activityId,
    run: run?.id,
  }
  if (
    (
      await c.db.query(
        `select from delivery_stops where target_id::text=($1::jsonb->>scope) and (stopped or stopped_at >= (select created_at from runs where id=$2))`,
        [targets, run?.id ?? null],
      )
    ).rowCount
  )
    fail(409, 'EXECUTION_STOPPED')
}
const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex')
async function home(c: Context, agentId: string) {
  const { rows } = await c.db.query<{ path: string; version: number; content: string | null }>(
    `select distinct on (path) path,version,content from bot_home_versions where bot_id=principal() order by path,version desc`,
  )
  return rows.flatMap(({ path, version, content }) =>
    content !== null && (homeAccess(path, false) !== 'denied' || path === instructions(agentId))
      ? [{ path, version, digest: digest(content) }]
      : [],
  )
}
async function artifactManifest(c: Context, issue: Issue, ids: string[]) {
  const files = []
  for (const id of new Set(ids)) {
    const row = (
      await c.db.query(
        `select f.object_id from files f join records r on r.id=f.record_id where r.id=$1 and r.issue_id=$2 and r.kind='attachment'`,
        [id, issue.id],
      )
    ).rows[0]
    if (!row) fail(409, 'ARTIFACT_UNAVAILABLE')
    const bytes = await read(c.workspace.id, row.object_id).catch(() => fail(409, 'ARTIFACT_UNAVAILABLE'))
    files.push({ id, digest: digest(bytes) })
  }
  return files
}
export async function checkpoint(c: Context, issue: Issue, run: Run) {
  if (!c.body.portable) return {}
  if (run.data?.primaryId) fail(403, 'PRIMARY_REQUIRED')
  if (issue.revision !== run.revision) fail(409, 'REVISION_CHANGED')
  const p = parse(portable, c.body.portable)
  const files = await artifactManifest(c, issue, p.fileIds)
  const { rows: references } = await c.db.query(
    `select id,kind from records where issue_id=$1 and kind in ('decision','blocker','memory') and (kind<>'memory' or data->>'shared'='true') order by id desc limit 100`,
    [issue.id],
  )
  return { portable: p, files, references, goal: issue.title, home: run.data?.home }
}
export function humanAdmin(c: Context) {
  if (!c.admin || c.actor.type !== 'human') fail(403, 'HUMAN_ADMIN_REQUIRED')
}
async function previous(c: Context, issue: Issue, runId: unknown, checkpointId: string) {
  const row = (
    await c.db.query(
      `select * from runs where issue_id=$1 and data->>'primaryId' is null order by id desc limit 1 for update`,
      [issue.id],
    )
  ).rows[0]
  if (
    !row ||
    row.id !== runId ||
    row.actor_id !== issue.assigneeId ||
    issue.assignment !== 'accepted' ||
    row.revision !== issue.revision ||
    !['running', 'suspended', 'lost'].includes(row.status)
  )
    fail(409, 'STALE_RUN')
  const latest = (
    await c.db.query(
      `select id from records where issue_id=$1 and kind='checkpoint' and data->>'runId'=$2 order by id desc limit 1`,
      [issue.id, runId],
    )
  ).rows[0]
  if (latest?.id !== checkpointId) fail(409, 'STALE_CHECKPOINT')
  return camel<Run>(row)
}
export async function approveSwitch(c: Context) {
  humanAdmin(c)
  const { issue, record } = await lockedRecord(c, ['checkpoint'])
  const p = parse(portable, record.data.portable)
  if (p.external === 'unknown') fail(409, 'EXTERNAL_RESULT_UNKNOWN')
  const plan = parse(switchPlan, c.body)
  const old = await previous(c, issue, record.data.runId, record.id)
  if (record.data.switch) fail(409, 'ALREADY_RESOLVED')
  const target = (
    await c.db.query(
      `select max(version) as version from agent_config_revisions a join routing_bindings b using(workspace_id,bot_id,agent_id) where a.bot_id=$1 and a.agent_id=$2 and b.id=$3 and b.project_id=$4 and b.state='active'`,
      [old.actorId, plan.agentId, plan.bindingId, issue.projectId],
    )
  ).rows[0]
  if (!target.version) fail(409, 'BINDING_UNAVAILABLE')
  const result = await changeRecord(c, record, {
    switch: { ...plan, configVersion: target.version, approvedBy: c.actor.id },
  })
  await c.event('run.switch.approved', issue.id, { runId: old.id, checkpointId: record.id, bindingId: plan.bindingId })
  return result
}
async function replace(c: Context, issue: Issue) {
  const input = parse(continuation, c.body.continuation)
  const row = (
    await c.db.query(
      `select data from records where id=$1 and issue_id=$2 and actor_id=principal() and kind='checkpoint' for update`,
      [input.checkpointId, issue.id],
    )
  ).rows[0]
  const plan = row?.data.switch
  if (!plan || plan.bindingId !== c.body.bindingId || plan.agentId !== c.body.agentId) fail(403, 'SWITCH_NOT_APPROVED')
  const old = await previous(c, issue, row.data.runId, input.checkpointId)
  const p = parse(portable, row.data.portable)
  const files = await artifactManifest(c, issue, p.fileIds)
  if (
    input.baseline !== p.baseline ||
    input.files.length !== files.length ||
    files.some(
      (f) =>
        !input.files.some((a) => a.id === f.id && a.digest === f.digest) ||
        !row.data.files.some((a: typeof f) => a.id === f.id && a.digest === f.digest),
    )
  )
    fail(409, 'CHECKPOINT_MISMATCH')
  if (old.status !== 'lost')
    await c.db.query(
      `update runs set status='canceled',lease_until=clock_timestamp(),updated_at=clock_timestamp() where id=$1`,
      [old.id],
    )
  await c.event('run.replaced', issue.id, {
    runId: old.id,
    checkpointId: input.checkpointId,
    deviceStop: 'unconfirmed',
  })
  return { old, checkpointId: input.checkpointId, configVersion: plan.configVersion }
}
async function primary(c: Context, issue: Issue, id: string) {
  const row = (
    await c.db.query(
      `select * from runs where issue_id=$1 and actor_id=principal() and id=$2 and status='running' and data->>'primaryId' is null and data->>'scope'='write' and lease_until>clock_timestamp() for update`,
      [issue.id, id],
    )
  ).rows[0]
  if (!row) fail(409, 'STALE_PRIMARY')
  return camel<Run>(row)
}
export async function snapshot(c: Context, issue: Issue, scope: string) {
  safePayload(c)
  const primaryId = parse(uuid.optional(), c.body.primaryId)
  if (primaryId && c.body.continuation) fail(400, 'INVALID_INPUT')
  const parent = primaryId ? await primary(c, issue, primaryId) : undefined
  const prior = c.body.continuation ? await replace(c, issue) : undefined
  const intent = (
    await c.db.query(`select data from records where kind='delivery_intent' and issue_id=$1 order by id desc limit 1`, [
      issue.id,
    ])
  ).rows[0]?.data
  if (intent?.notBefore && Date.parse(intent.notBefore) > Date.now()) fail(409, 'TOO_EARLY')
  const route = await reserve(c, issue)
  if (prior && prior.configVersion !== route.configVersion) fail(409, 'CONFIG_VERSION_CONFLICT')
  const data = {
    ...route,
    scope,
    primaryId,
    activityId: parent?.data?.activityId ?? prior?.old.data?.activityId ?? randomUUID(),
    worktreeId: randomUUID(),
    home: await home(c, parse(uuid, route.agentId)),
    manifest: await manifest(c, issue),
    previousRunId: prior?.old.id,
    checkpointId: prior?.checkpointId,
  }
  await checkStops(c, issue, data)
  return data
}
export async function validate(c: Context, issue: Issue, run: Run) {
  safePayload(c)
  await checkStops(c, issue, run.data ?? {}, run)
  if (run.data?.primaryId) await primary(c, issue, parse(uuid, run.data.primaryId))
  await revalidate(c, run)
}
