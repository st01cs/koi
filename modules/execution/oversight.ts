import { type Context, camel, fail, type Register } from '../../apps/api/core.ts'
import type { Issue, RecordItem, Run } from '../../packages/contracts/index.ts'
import {
  consumption,
  control,
  decision,
  guidance,
  intent,
  permission,
  receipt,
  reconciliation,
} from '../../packages/operations/delivery.ts'
import {
  changeRecord,
  checkVersion,
  completeTask,
  lockedRecord,
  member,
  notify,
  parse,
  recipient,
  terminal,
  uuid,
} from './common.ts'
import { approveSwitch, controlLock, humanAdmin } from './leased.ts'

const source = {
  workspace: 'select from spaces where id=tenant() and id=$1',
  project: 'select from projects where id=$1',
  bot: `select from bots where actor_id=$1 and kind='ordinary'`,
  agent: 'select from agent_configs where agent_id=$1',
  binding: 'select from routing_bindings b join projects p on p.id=b.project_id where b.id=$1',
  device: 'select from routing_devices where id=$1',
  run: 'select from runs where id=$1',
  activity: `select from runs where data->>'activityId'=$1`,
}
async function stop(c: Context) {
  humanAdmin(c)
  const { scope, targetId, action, reason } = parse(control, c.body)
  await controlLock(c, true)
  if (!(await c.db.query(source[scope], [targetId])).rowCount) fail(404, 'SCOPE_NOT_FOUND')
  const stopped = action === 'stop'
  const deviceStop = 'unconfirmed'
  if (!stopped) {
    const result = await c.db.query(
      `update delivery_stops set stopped=false,actor_id=principal(),reason=$3 where scope=$1 and target_id=$2 and stopped`,
      [scope, targetId, reason],
    )
    if (!result.rowCount) fail(409, 'NOT_STOPPED')
  } else
    await c.db.query(
      `insert into delivery_stops(scope,target_id,reason,stopped) values($1,$2,$3,true) on conflict(workspace_id,scope,target_id) do update set stopped=true,stopped_at=clock_timestamp(),actor_id=principal(),reason=excluded.reason`,
      [scope, targetId, reason],
    )
  const revoked = stopped
    ? (
        await c.db.query(
          `with targets as (
      select r.id from runs r join issues i on i.id=r.issue_id
      where r.status in ('running','suspended') and case $1::text
        when 'workspace' then r.workspace_id::text when 'project' then i.project_id::text when 'run' then r.id::text
        when 'bot' then r.actor_id::text when 'device' then r.data->>'runnerId' else r.data->>($1||'Id') end=$2
    )
    update runs r set status='canceled',lease_until=clock_timestamp(),updated_at=clock_timestamp(),data=r.data||$3::jsonb
    where r.status in ('running','suspended') and
      (r.id in (select id from targets) or r.data->>'primaryId' in (select id::text from targets))
    returning r.id`,
          [scope, targetId, { deviceStop }],
        )
      ).rows.map((r) => r.id)
    : []
  const result = { scope, targetId, stopped, revoked, deviceStop }
  await c.event(`delivery.${action}`, null, {
    ...result,
    reason,
    projectId: scope === 'project' ? targetId : undefined,
  })
  return result
}
async function schedule(c: Context) {
  humanAdmin(c)
  const botId = parse(uuid, c.params.botId)
  const input = parse(intent, c.body)
  if ((input.intent === 'schedule') !== !!input.notBefore) fail(400, 'INVALID_START_TIME')
  let issue = await c.issue(c.params.ref!, true)
  if (terminal(issue)) fail(409, 'ISSUE_CLOSED')
  checkVersion(issue, input.version)
  if (
    !(await c.db.query(`select from bots where actor_id=$1 and kind='ordinary' and state='active'`, [botId])).rowCount
  )
    fail(403, 'BOT_UNAVAILABLE')
  await recipient(c, issue, botId)
  if (issue.assigneeId !== botId) issue = await c.update(issue.id, { assigneeId: botId, version: issue.version })
  else if (
    (await c.db.query(`select from runs where issue_id=$1 and status in ('running','suspended')`, [issue.id])).rowCount
  )
    fail(409, 'RUN_ACTIVE')
  const task = await c.record('delivery_intent', { ...input, botId, version: issue.version }, issue.id)
  if (input.intent !== 'assign') await notify(c, issue, botId, `delivery.${input.intent}`)
  return task
}
async function active(c: Context, id: string) {
  const row = (
    await c.db.query(
      `select * from runs where id=$1 and status='running' and lease_until>clock_timestamp() and data ? 'agentId' for update`,
      [id],
    )
  ).rows[0]
  if (!row) fail(409, 'STALE_RUN')
  return camel<Run>(row)
}
async function guide(c: Context) {
  if (c.actor.type !== 'human') fail(403, 'HUMAN_ONLY')
  await member(c)
  const run = await active(c, parse(uuid, c.params.id))
  const issue = await c.issue(run.issueId)
  const task = await c.record(
    'guidance',
    { ...parse(guidance, c.body), status: 'sent', revision: issue.revision, runId: run.id, toId: run.actorId },
    issue.id,
  )
  await notify(c, issue, run.actorId, 'guidance', task)
  return task
}
export async function acknowledge(c: Context, issue: Issue, run: Run) {
  const { guidanceId, status } = parse(receipt, c.body)
  const row = (
    await c.db.query(
      `select * from records where id=$1 and issue_id=$2 and kind='guidance' and data->>'runId'=$3 for update`,
      [guidanceId, issue.id, run.id],
    )
  ).rows[0]
  if (!row || row.data.status !== (status === 'received' ? 'sent' : 'received')) fail(409, 'STALE_GUIDANCE')
  if (
    status === 'received' &&
    row.data.delivery === 'checkpoint' &&
    !(
      await c.db.query(`select from records where id>$1 and issue_id=$2 and kind='checkpoint' and data->>'runId'=$3`, [
        guidanceId,
        issue.id,
        run.id,
      ])
    ).rowCount
  )
    fail(409, 'CHECKPOINT_REQUIRED')
  const result = await changeRecord(c, row, { status, [`${status}At`]: new Date().toISOString() })
  if (status !== 'received') await completeTask(c, result)
  await c.event(`guidance.${status}`, issue.id, { runId: run.id, guidanceId })
  return result
}
export async function request(c: Context, issue: Issue, run: Run) {
  const data = parse(permission, c.body)
  const to = await recipient(c, issue, data.toId)
  if (
    to.role !== 'admin' ||
    !(await c.db.query(`select from members where actor_id=$1 and type='human'`, [data.toId])).rowCount
  )
    fail(403, 'INVALID_APPROVER')
  const stale = await c.db.query(
    `update records set data=data||'{"status":"superseded"}',updated_at=clock_timestamp() where issue_id=$1 and kind='tool_request' and data->>'runId'=$2 and data->>'tool'=$3 and data->>'status' in ('open','approved') returning id`,
    [issue.id, run.id, data.tool],
  )
  for (const r of stale.rows) await completeTask(c, { id: r.id, issueId: issue.id })
  const task = await c.record(
    'tool_request',
    {
      ...data,
      runId: run.id,
      agentId: run.data?.agentId,
      runnerId: run.data?.runnerId,
      bindingId: run.data?.bindingId,
      revision: issue.revision,
      version: issue.version,
      status: 'open',
      expiresAt: new Date(Date.now() + data.minutes * 60000).toISOString(),
    },
    issue.id,
  )
  await notify(c, issue, data.toId, 'tool_request', task)
  return task
}
function match(issue: Issue, r: RecordItem, input: { tool: string; target: string; version: number }) {
  const d = r.data
  if (
    d.version !== issue.version ||
    d.revision !== issue.revision ||
    d.version !== input.version ||
    d.tool !== input.tool ||
    d.target !== input.target ||
    Date.parse(String(d.expiresAt)) <= Date.now()
  )
    fail(409, 'STALE_APPROVAL')
}
async function decide(c: Context) {
  humanAdmin(c)
  const { record, issue } = await lockedRecord(c, ['tool_request'])
  if (record.data.toId !== c.actor.id) fail(403, 'NOT_RECIPIENT')
  const input = parse(decision, c.body)
  if (record.data.status !== (input.decision === 'revoke' ? 'approved' : 'open')) fail(409, 'ALREADY_RESOLVED')
  const status = input.decision === 'deny' ? 'declined' : input.decision === 'revoke' ? 'revoked' : 'approved'
  if (status === 'approved') {
    match(issue, record, input)
    const run = await active(c, parse(uuid, record.data.runId))
    if (run.actorId !== record.actorId || issue.assigneeId !== run.actorId || terminal(issue))
      fail(409, 'STALE_APPROVAL')
    await recipient(c, issue, run.actorId)
  }
  const result = await changeRecord(c, record, {
    status,
    decision: input.decision,
    resolvedBy: c.actor.id,
    resolvedAt: new Date().toISOString(),
  })
  await completeTask(c, record)
  await c.event(`tool.${status}`, issue.id, { recordId: record.id, runId: record.data.runId, decision: input.decision })
  await notify(c, issue, record.actorId, `tool.${status}`)
  return result
}
export async function consume(c: Context, issue: Issue, run: Run) {
  const input = parse(consumption, c.body)
  const row = (
    await c.db.query(
      `select * from records where id=$1 and issue_id=$2 and kind='tool_request' and actor_id=principal() and data->>'runId'=$3 and data->>'status'='approved' for update`,
      [input.requestId, issue.id, run.id],
    )
  ).rows[0]
  if (!row) fail(403, 'NOT_GRANTED')
  match(issue, camel<RecordItem>(row), input)
  if (
    !(
      await c.db.query(
        `select from members m where m.actor_id=$1 and m.type='human' and m.status='active' and m.role='admin' and not exists(select from project_roles where actor_id=m.actor_id and project_id=$2 and role='none') for share`,
        [row.data.resolvedBy, issue.projectId],
      )
    ).rowCount
  )
    fail(403, 'NOT_GRANTED')
  if (
    !(
      await c.db.query(
        `select from routing_devices d join agent_config_revisions a on a.bot_id=principal() where d.id=$1 and a.agent_id=$2 and a.version=$3 and d.report->'tools' ? $4 and a.config->'tools' ? $4`,
        [run.data?.runnerId, run.data?.agentId, run.data?.configVersion, input.tool],
      )
    ).rowCount
  )
    fail(403, 'TOOL_DENIED')
  if (row.data.decision === 'once') await changeRecord(c, row, { status: 'consumed' })
  return c.record('tool_use', { ...input, runId: run.id, externalAuthorizationRequired: true }, issue.id)
}
export async function reconcile(c: Context, issue: Issue, run: Run) {
  const input = parse(reconciliation, c.body)
  const row = (
    await c.db.query(
      `select data from runs where id=$1 and issue_id=$2 and data->>'primaryId'=$3 and status='succeeded' for update`,
      [input.helperId, issue.id, run.id],
    )
  ).rows[0]
  if (!row || row.data.reconciliationId) fail(409, 'HELPER_NOT_PENDING')
  if (
    input.decision === 'accepted' &&
    (
      await c.db.query(
        `select from runs where issue_id=$1 and data->>'primaryId'=$2 and data->>'resolution' in ('accepted','resolved') and data->'artifacts' ?| $3::text[]`,
        [issue.id, run.id, row.data.artifacts ?? []],
      )
    ).rowCount
  )
    fail(409, 'PATCH_CONFLICT')
  const result = await c.record('reconciliation', { ...input, runId: run.id }, issue.id)
  await c.db.query(`update runs set data=data||$2::jsonb where id=$1`, [
    input.helperId,
    { resolution: input.decision, reconciliationId: result.id },
  ])
  return result
}
export function oversight(add: Register) {
  add('POST', '/bots/:botId/delivery/:ref', schedule, 'admin')
  add('POST', '/delivery/control', stop, 'admin')
  add('POST', '/runs/:id/guide', guide)
  add('POST', '/delivery/approvals/:id', decide, 'admin')
  add('POST', '/delivery/checkpoints/:id/switch', approveSwitch, 'admin')
}
