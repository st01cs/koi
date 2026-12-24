import { z } from 'zod'
import { fail, project, type Context, type Register } from '../../apps/api/core.ts'
import { confirmAttribution, targets } from './attribution.ts'
import { baseUrl, reader, seal, search } from './jira.ts'
import { botMapping, csvTickets, digest, ImportError, mapping, type Ticket } from './model.ts'
import { batch, type Job } from './worker.ts'

const credentials = z.object({ token: z.string().regex(/^[\x21-\x7e]{1,4096}$/), email: z.email().optional() })
const input = z.object({
  source: z.enum(['cloud', 'dc']),
  mode: z.enum(['api', 'csv']),
  projectId: z.uuid(),
  csv: z
    .string()
    .max(64 * 1024 * 1024)
    .optional(),
  url: z.string().max(1000).optional(),
  projectKey: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_]{0,99}$/)
    .optional(),
  mapping: mapping.prefault({}),
})
const botInput = input.extend({ mapping: botMapping.prefault({}) })
function encrypt(c: Context, job: Job) {
  const parsed = credentials.safeParse(c.body)
  if (!parsed.success || (job.source === 'cloud' && !parsed.data.email)) fail(422, 'JIRA_CREDENTIALS_REQUIRED')
  return seal(`${c.workspace.id}:${job.id}:${job.origin}`, parsed.data.token, parsed.data.email)
}
const summary = (
  attribution = false,
) => `select j.id,j.project_id "projectId",j.source,j.mode,j.status,j.phase,j.error,j.created_at "createdAt",j.updated_at "updatedAt",j.enabled_at "enabledAt",j.options->>'url' url,j.options->>'projectKey' "projectKey",stats.*
 ${attribution ? `,j.options->'mapping'->'identities' identities,j.options->'mapping'->'draftBots' "draftBots"` : ''}
 from jira_jobs j join projects p on j.project_id=p.id cross join lateral (
 select count(*)::int total,count(*) filter(where status in ('created','updated','skipped','conflict','failed'))::int processed,
 count(*) filter(where status='created')::int created,count(*) filter(where status='updated')::int updated,
 count(*) filter(where status='skipped')::int skipped,count(*) filter(where status='failed')::int failed,
 count(*) filter(where status='conflict')::int conflicts,count(*) filter(where cardinality(warnings)>0)::int warnings
 from jira_rows where job_id=j.id) stats`
async function report(c: Context, id: string) {
  const job = (await c.db.query(summary(c.workspace.botModel === true) + ' where j.id=$1', [id])).rows[0]
  if (!job) fail(404, 'IMPORT_NOT_FOUND')
  const offset = z.coerce
      .number()
      .int()
      .min(0)
      .parse(c.query.offset ?? 0),
    limit = z.coerce
      .number()
      .int()
      .min(1)
      .max(500)
      .parse(c.query.limit ?? 100)
  const { rows } = await c.db.query(
    `select ordinal,key,ticket->>'title' title,status,target_key "targetKey",issue_id "issueId",warnings,error,
    ticket->>'url' url,ticket->>'type' type,ticket->>'status' "mappedStatus",ticket->'assignee' assignee,ticket->'reporter' reporter,
    ticket->>'parent' parent,ticket->'blockedBy' "blockedBy",jsonb_array_length(ticket->'records') records,jsonb_array_length(ticket->'files') files
    from jira_rows where job_id=$1 order by ordinal limit $2 offset $3`,
    [id, limit, offset],
  )
  return { ...job, rows }
}
async function stage(c: Context, job: Job, tickets: Ticket[], offset: number) {
  if (offset + tickets.length > 100000) throw new ImportError('Import exceeds 100,000 rows')
  const values = tickets.map((t, i) => ({
    ordinal: offset + i + 1,
    key: t.key,
    source_id: t.id,
    ticket: t,
    fingerprint: digest(t),
    warnings: t.warnings,
    error: !t.title ? 'Missing summary' : !/^[\w]+-\d{1,12}$/.test(t.key) ? 'Invalid Jira key' : null,
  }))
  await c.db.query(
    `insert into jira_rows(job_id,ordinal,key,source_id,ticket,fingerprint,warnings,error,status)
    select $1,ordinal,key,source_id,ticket,fingerprint,warnings,error,case when error is null then 'create' else 'failed' end
    from jsonb_to_recordset($2::jsonb) as r(ordinal int,key text,source_id text,ticket jsonb,fingerprint text,warnings text[],error text)`,
    [job.id, JSON.stringify(values)],
  )
}
async function preview(c: Context, job: Job) {
  const { db } = c
  await db.query(
    `update jira_rows r set status='failed',error='Duplicate Jira key' where job_id=$1 and key in
    (select key from jira_rows where job_id=$1 group by key having count(*)>1)`,
    [job.id],
  )
  await db.query(
    `with reverse_edges as (
    select edge.target,jsonb_agg(r.key order by r.key) as sources from jira_rows r
    cross join lateral jsonb_array_elements_text(r.ticket->'blocks') as edge(target)
    where r.job_id=$1 and r.status='create' group by edge.target
  ) update jira_rows target set ticket=jsonb_set(target.ticket,'{blockedBy}',(target.ticket->'blockedBy')||e.sources)
    from reverse_edges e where target.job_id=$1 and target.key=e.target`,
    [job.id],
  )
  await db.query(
    `update jira_rows r set status=case when i.id is null then 'conflict' when s.fingerprint=r.fingerprint then 'skip'
    when i.version<>s.version or (r.ticket->>'updated')::timestamptz < s.source_updated then 'conflict' else 'update' end,
    issue_id=i.id,target_key=i.key from jira_sources s left join issues i on i.id=s.issue_id
    where r.job_id=$1 and r.status='create' and s.project_id=$2 and s.origin=$3 and s.key=r.key`,
    [job.id, job.project_id, job.origin],
  )
  await db.query(
    `update jira_rows set error='Target was modified, deleted or has a newer source version.' where job_id=$1 and status='conflict'`,
    [job.id],
  )
  await db.query(
    `update jira_rows r set warnings=array_append(warnings,'Key occupied. A new key will be allocated.') where job_id=$1 and status='create' and exists(select from issues i where i.key=r.key)`,
    [job.id],
  )
  await db.query(`update jira_jobs set status='preview',phase='write',error=null,updated_at=now() where id=$1`, [
    job.id,
  ])
}
async function start(c: Context) {
  const botModel = c.workspace.botModel === true
  const data = (botModel ? botInput : input).parse(c.body),
    p = await project(c, data.projectId)
  const url = data.url ? baseUrl(data.url) : ''
  if (data.mode === 'api' && (!url || !data.projectKey)) fail(422, 'JIRA_URL_AND_PROJECT_REQUIRED')
  if (data.mode === 'csv' && !data.csv) fail(422, 'CSV_REQUIRED')
  const draftIds = await targets(c, data.mapping)
  const options = {
    url,
    mapping: data.mapping,
    statuses: p.statuses,
    projectKey: data.projectKey ?? '',
    ...(botModel ? { botModel, draftIds } : {}),
  }
  const job = (
    await c.db.query<Job>(
      `insert into jira_jobs(project_id,actor_id,source,mode,origin,options,status,phase)
    values ($1,$2,$3,$4,$5,$6,'reading','read') returning *`,
      [p.id, c.actor.id, data.source, data.mode, `${data.source}:${url}`, options],
    )
  ).rows[0]!
  if (data.mode === 'api') await c.db.query('update jira_jobs set credential=$2 where id=$1', [job.id, encrypt(c, job)])
  else {
    let buffer: Ticket[] = [],
      count = 0
    for await (const ticket of csvTickets(data.csv!, options)) {
      buffer.push(ticket)
      if (buffer.length === 500) {
        await stage(c, job, buffer, count)
        count += buffer.length
        buffer = []
      }
    }
    if (!count && !buffer.length) fail(422, 'EMPTY_CSV')
    if (buffer.length) await stage(c, job, buffer, count)
    await preview(c, job)
  }
  return report(c, job.id)
}
async function control(c: Context, action: string) {
  const id = z.uuid().parse(c.params.id)
  const job = (
    await c.db.query<Job>(
      `select j.* from jira_jobs j join projects p on p.id=j.project_id where j.id=$1 for update of j`,
      [id],
    )
  ).rows[0]
  if (!job) fail(404, 'IMPORT_NOT_FOUND')
  const { db } = c
  let status = job.status,
    phase = job.phase,
    credential = job.credential
  if (action === 'confirm' && status === 'preview') {
    if (c.workspace.botModel === true) await confirmAttribution(c, job)
    status = 'running'
    phase = 'write'
  } else if (action === 'pause' && ['reading', 'running'].includes(status)) status = 'paused'
  else if (action === 'resume' && status === 'paused') status = phase === 'read' ? 'reading' : 'running'
  else if (action === 'retry' && ['completed', 'failed'].includes(status)) {
    if (phase !== 'read') {
      await db.query(
        `update jira_rows set status='create',error=null,linked=false where job_id=$1 and status='failed' and error not in ('Duplicate Jira key','Invalid Jira key','Missing summary')`,
        [id],
      )
      phase = 'write'
    }
    status = phase === 'read' ? 'reading' : 'running'
    if (job.mode === 'api' && (c.body.token || !credential)) credential = encrypt(c, job)
  } else if (action === 'enable' && status === 'completed') {
    await db.query(
      `update issues i set fields=jsonb_set(i.fields,'{jira,automation}','true') from jira_sources s where s.issue_id=i.id and s.job_id=$1`,
      [id],
    )
    await db.query('update jira_jobs set enabled_at=coalesce(enabled_at,now()) where id=$1', [id])
  } else fail(409, 'INVALID_IMPORT_STATE')
  await db.query(
    `update jira_jobs set status=$2,phase=$3,credential=$4,attempts=0,error=null,available_at=now(),updated_at=now(),actor_id=$5 where id=$1`,
    [id, status, phase, credential, c.actor.id],
  )
  await c.event(`import.${action}`, null, { projectId: job.project_id, jobId: id })
  return report(c, id)
}
export function register(add: Register) {
  const safe = (run: (c: Context) => Promise<unknown>) => async (c: Context) => {
    if (!c.admin || (c.workspace.botModel === true && c.actor.type !== 'human')) fail(403, 'ADMIN_REQUIRED')
    try {
      return await run(c)
    } catch (e) {
      if (e instanceof ImportError) fail(422, 'INVALID_IMPORT', e.message)
      throw e
    }
  }
  add('POST', '/imports', safe(start), 'admin')
  add(
    'GET',
    '/imports',
    safe(async (c) => {
      const projectId = z.uuid().optional().parse(c.query.projectId)
      const { rows } = await c.db.query(
        summary() + ' where ($1::uuid is null or j.project_id=$1) order by j.created_at desc',
        [projectId],
      )
      return { items: rows, total: rows.length }
    }),
    'admin',
  )
  add(
    'GET',
    '/imports/lookup',
    safe(async (c) => {
      const { rows } = await c.db.query(
        `select i.id,i.key,s.key "originalKey",s.url,s.origin from jira_sources s join issues i on i.id=s.issue_id where s.key=$1`,
        [c.query.key],
      )
      return { items: rows, total: rows.length }
    }),
    'admin',
  )
  add(
    'GET',
    '/imports/:id',
    safe((c) => report(c, z.uuid().parse(c.params.id))),
    'admin',
  )
  for (const action of ['confirm', 'pause', 'resume', 'retry', 'enable'])
    add(
      'POST',
      `/imports/:id/${action}`,
      safe((c) => control(c, action)),
      'admin',
    )
}

export async function tick(c: Context) {
  const { db } = c
  const botModel = c.workspace.botModel === true
  if (!c.admin || (botModel && c.actor.type !== 'human')) return
  const job = (
    await db.query<Job>(
      `select j.* from jira_jobs j join projects p on p.id=j.project_id
    where j.status in ('reading','running') and j.available_at<=now() ${botModel ? 'and j.actor_id=$1' : ''}
    order by j.updated_at,j.id limit 1 for update of j skip locked`,
      botModel ? [c.actor.id] : [],
    )
  ).rows[0]
  if (!job) return
  const previous = c.migrating
  await db.query('savepoint migration_batch')
  try {
    const allowed = await db.query(
      `select from members where actor_id=$1 and status='active' and role='admin' ${botModel ? "and type='human'" : ''}
       and not exists(select from project_roles where actor_id=$1 and project_id=$2 and role='none') for share`,
      [job.actor_id, job.project_id],
    )
    if (!allowed.rowCount) throw new ImportError('Import administrator access revoked')
    if (botModel && !job.options.botModel) throw new ImportError('A new v2 import preview is required')
    const read =
      job.mode === 'api'
        ? reader(job.options.url, `${c.workspace.id}:${job.id}:${job.origin}`, job.credential ?? '')
        : undefined
    if (job.phase === 'read' && read) {
      const page = await search(read, job.source, job.options.projectKey, job.cursor, job.options)
      const count = (await db.query('select count(*)::int n from jira_rows where job_id=$1', [job.id])).rows[0].n
      await stage(c, job, page.tickets, count)
      if (!page.next) await preview(c, job)
      else await db.query('update jira_jobs set cursor=$2 where id=$1', [job.id, page.next])
    } else {
      c.migrating = true
      const done = await batch(c, job, read)
      c.migrating = previous
      if (done) {
        const totals = (await db.query(summary() + ' where j.id=$1', [job.id])).rows[0]
        await c.event('import.completed', null, {
          projectId: job.project_id,
          jobId: job.id,
          total: totals.total,
          failed: totals.failed,
          conflicts: totals.conflicts,
        })
      }
    }
    await db.query('update jira_jobs set updated_at=now(),attempts=0,error=null where id=$1', [job.id])
  } catch (e) {
    await db.query('rollback to savepoint migration_batch')
    const delay = e instanceof ImportError && job.attempts < 4 ? e.retryAfter : 0
    await db.query(
      `update jira_jobs set status=case when $2::int>0 then status else 'failed' end,error=$3,attempts=attempts+1,available_at=now()+make_interval(secs=>$2::int),updated_at=now() where id=$1`,
      [job.id, delay, e instanceof ImportError ? e.message : 'Import batch failed'],
    )
  } finally {
    c.migrating = previous
    await db.query('release savepoint migration_batch')
  }
}
