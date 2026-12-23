import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { fail, type Context, type Register } from '../../apps/api/core.ts'
import { active, id, label, list, param, parse, project, row, triggers, unpaused } from './shared.ts'
import { authorized, enabled } from './shared.ts'

const hooks = 'id,project_id,name,direction,url,events,enabled'
const repos = 'id,project_id,repository,token_env,enabled'
const repo = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}$/)
const digest = z.string().regex(/^[a-f0-9]{40}$/)
const destination = z
  .url({ protocol: /^https$/ })
  .max(2048)
  .refine((v) => {
    const u = new URL(v)
    return !(u.username || u.password || u.search || u.hash || u.port) && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(u.hostname)
  })
function configured(name: string, workspace: string): unknown {
  try {
    return JSON.parse(process.env[name] ?? '{}')[workspace]
  } catch {
    return undefined
  }
}
function permitted(c: Context, url: string) {
  const urls = configured('WEBHOOK_DESTINATIONS', c.workspace.id)
  if (!Array.isArray(urls) || !urls.includes(url)) fail(403, 'WEBHOOK_DESTINATION_DENIED')
}
function secret(c: Context, hookId: string) {
  const master = process.env.AUTOMATION_SECRET ?? process.env.BETTER_AUTH_SECRET
  if (!master || Buffer.byteLength(master) < 32) fail(503, 'WEBHOOK_KEY_UNCONFIGURED')
  return createHmac('sha256', master).update(`webhook.v1.${c.workspace.id}.${hookId}`).digest('base64url')
}
export function sign(key: string, deliveryId: string, timestamp: number, payload: string) {
  return createHmac('sha256', key).update(`${deliveryId}.${timestamp}.${payload}`).digest('hex')
}
const envelope = z.strictObject({
  deliveryId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  timestamp: z.int(),
  payload: z.string().max(65536),
  signature: z.string().regex(/^[a-f0-9]{64}$/),
})
async function receive(c: Context) {
  const input = parse(envelope, c.body),
    hookId = param(c)
  const expected = sign(secret(c, hookId), input.deliveryId, input.timestamp, input.payload)
  if (
    Math.abs(Math.floor(Date.now() / 1000) - input.timestamp) > 300 ||
    !timingSafeEqual(Buffer.from(expected), Buffer.from(input.signature))
  )
    fail(401, 'BAD_SIGNATURE')
  const hook = (
    await c.db.query(
      `select project_id,creator_id from au_hooks where id=$1 and enabled and direction='in' for share`,
      [hookId],
    )
  ).rows[0]
  if (!hook) fail(404, 'HOOK_UNAVAILABLE')
  await project(c, hook.project_id)
  await authorized(c, hook.creator_id, hook.project_id, true)
  await unpaused(c, hook.project_id)
  let payload: unknown
  try {
    payload = JSON.parse(input.payload)
  } catch {
    fail(400, 'INVALID_PAYLOAD')
  }
  const data = parse(
    z.object({
      action: z
        .string()
        .regex(/^[a-zA-Z0-9_.-]{1,100}$/)
        .optional(),
      issueId: id.optional(),
    }),
    payload,
  )
  if (data.issueId && !enabled(await c.issue(data.issueId))) fail(409, 'MIGRATION_PAUSED')
  if (data.issueId && (await c.issue(data.issueId)).projectId !== hook.project_id) fail(403, 'PROJECT_MISMATCH')
  const saved = await c.db.query(
    `insert into au_deliveries(hook_id,event_id,payload,status,attempts) values($1,$2,$3,'received',1) on conflict do nothing returning id`,
    [hookId, input.deliveryId, data],
  )
  if (saved.rowCount)
    await c.event('webhook.received', data.issueId ?? null, {
      hookId,
      deliveryId: input.deliveryId,
      projectId: hook.project_id,
      action: data.action,
    })
  return { accepted: true, duplicate: !saved.rowCount }
}
export async function deliver(c: Context) {
  const d = (
    await c.db.query(
      `select d.*,h.url,h.project_id,h.creator_id from au_deliveries d join au_hooks h on h.id=d.hook_id where h.enabled and h.direction='out' and d.status='pending' and d.due<=now() and ${active('h.project_id')} order by d.due limit 1 for update of d,h skip locked`,
    )
  ).rows[0]
  if (!d) return
  let error: string | null = null
  try {
    await authorized(c, d.creator_id, d.project_id, true)
    await authorized(c, c.actor.id, d.project_id, false)
    await project(c, d.project_id)
    const issue = await c.issue(d.payload.issueId)
    if (!enabled(issue) || issue.projectId !== d.project_id) fail(409, 'WEBHOOK_ISSUE_DISABLED')
    permitted(c, d.url)
    const payload = JSON.stringify(d.payload),
      timestamp = Math.floor(Date.now() / 1000)
    const signature = sign(secret(c, d.hook_id), d.id, timestamp, payload)
    const response = await fetch(d.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': d.id },
      body: JSON.stringify({ deliveryId: d.id, timestamp, payload, signature }),
      redirect: 'error',
      signal: AbortSignal.timeout(1500),
    })
    await response.body?.cancel()
    if (!response.ok) error = `HTTP_${response.status}`
  } catch (e) {
    error =
      e instanceof Error && 'code' in e && typeof e.code === 'string' && e.code.startsWith('WEBHOOK_')
        ? e.code
        : 'DELIVERY_FAILED'
  }
  const status = !error ? 'sent' : d.attempts >= 4 ? 'failed' : 'pending'
  await c.db.query(
    `update au_deliveries set attempts=attempts+1,error=$2,status=$3,due=now()+interval '5 seconds'*power(2,attempts) where id=$1`,
    [d.id, error, status],
  )
  await c.event('webhook.attempt', null, {
    projectId: d.project_id,
    deliveryId: d.id,
    status,
    error,
    attempt: d.attempts + 1,
  })
}
function githubToken(c: Context, repository: string, env: string) {
  const config = configured('GITHUB_BINDINGS', c.workspace.id)
  if (
    !config ||
    typeof config !== 'object' ||
    !Object.hasOwn(config, repository) ||
    Reflect.get(config, repository) !== env
  )
    fail(403, 'GITHUB_REPOSITORY_DENIED')
  const token = process.env[env]
  if (!token) fail(503, 'GITHUB_UNCONFIGURED')
  return token
}
async function github<T>(path: string, token: string, schema: z.ZodType<T>, signal: AbortSignal) {
  try {
    const res = await fetch('https://api.github.com/repos/' + path, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' },
      signal,
      redirect: 'error',
    })
    if (!res.ok) {
      await res.body?.cancel()
      throw Error()
    }
    return schema.parse(await res.json())
  } catch {
    fail(502, 'GITHUB_SYNC_FAILED')
  }
}
const check = z.object({
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable(),
  head_sha: digest,
})
async function sync(c: Context) {
  const data = parse(
    z
      .strictObject({
        issueId: id,
        pr: z.int().positive().optional(),
        ref: z
          .string()
          .regex(/^[a-zA-Z0-9_][a-zA-Z0-9_./-]{0,200}$/)
          .refine((ref) => !ref.includes('..'))
          .optional(),
      })
      .refine((v) => !!v.pr !== !!v.ref),
    c.body,
  )
  const link = (await c.db.query(`select * from au_github where id=$1 and enabled for share`, [param(c)])).rows[0]
  if (!link) fail(404, 'GITHUB_UNAVAILABLE')
  if (!enabled(await c.issue(data.issueId))) fail(409, 'MIGRATION_PAUSED')
  if ((await c.issue(data.issueId)).projectId !== link.project_id) fail(403, 'PROJECT_MISMATCH')
  await unpaused(c, link.project_id)
  const token = githubToken(c, link.repository, link.token_env),
    signal = AbortSignal.timeout(3500)
  const pr = data.pr
    ? await github(
        `${link.repository}/pulls/${data.pr}`,
        token,
        z.object({
          head: z.object({ sha: digest, ref: z.string() }),
          state: z.enum(['open', 'closed']),
          merged: z.boolean(),
        }),
        signal,
      )
    : null
  const sha =
    pr?.head.sha ??
    (
      await github(
        `${link.repository}/commits/${encodeURIComponent(data.ref!)}`,
        token,
        z.object({ sha: digest }),
        signal,
      )
    ).sha
  const state = pr ? (pr.merged ? 'merged' : pr.state) : 'commit'
  const checks = await github(
    `${link.repository}/commits/${sha}/check-runs?per_page=100`,
    token,
    z.object({ total_count: z.int(), check_runs: z.array(check) }),
    signal,
  )
  if (checks.total_count !== checks.check_runs.length || checks.check_runs.some((v) => v.head_sha !== sha))
    fail(409, 'INCOMPLETE_CHECKS')
  const saved = row(
    (
      await c.db.query(
        `insert into au_snapshots(github_id,issue_id,repository,pr,branch,sha,state,checks) values($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
        [
          link.id,
          data.issueId,
          link.repository,
          data.pr,
          pr?.head.ref ?? (data.ref === sha ? null : data.ref),
          sha,
          state,
          JSON.stringify(checks.check_runs),
        ],
      )
    ).rows,
  )
  await c.event('github.synced', data.issueId, { snapshotId: saved.id, repository: link.repository, sha, state })
  return saved
}
export function integrations(add: Register) {
  add(
    'GET',
    '/webhooks',
    (c) => list(c, `select ${hooks} from au_hooks where project_id in(select id from projects) order by id desc`),
    'admin',
  )
  add(
    'POST',
    '/webhooks',
    async (c) => {
      const h = parse(
        z.strictObject({
          name: label,
          projectId: id,
          direction: z.enum(['in', 'out']),
          url: destination.optional(),
          events: z.array(triggers).max(32).default([]),
        }),
        c.body,
      )
      await project(c, h.projectId)
      if (h.direction === 'out') {
        if (!h.url || !h.events.length) fail(400, 'URL_AND_EVENTS_REQUIRED')
        permitted(c, h.url)
      }
      const saved = row(
        (
          await c.db.query(
            `insert into au_hooks(name,creator_id,project_id,direction,url,events) values($1,$2,$3,$4,$5,$6) returning ${hooks}`,
            [h.name, c.actor.id, h.projectId, h.direction, h.url, h.events],
          )
        ).rows,
      )
      await c.event('webhook.created', null, { hookId: saved.id, projectId: h.projectId })
      return { ...saved, secret: secret(c, String(saved.id)) }
    },
    'admin',
  )
  add('POST', '/webhooks/:id/receive', receive)
  add(
    'GET',
    '/deliveries',
    (c) =>
      list(
        c,
        `select id,hook_id,event_id,status,attempts,error,created_at from au_deliveries where hook_id in(select id from au_hooks where project_id in(select id from projects)) order by id desc limit 200`,
      ),
    'admin',
  )
  add(
    'POST',
    '/deliveries/:id/replay',
    async (c) => {
      const saved = row(
        (
          await c.db.query(
            `update au_deliveries d set status='pending',attempts=0,error=null,due=now() from au_hooks h where d.id=$1 and h.id=d.hook_id and h.direction='out' and h.enabled and h.project_id in(select id from projects) returning d.id,d.status`,
            [param(c)],
          )
        ).rows,
      )
      await c.event('webhook.replayed', null, { deliveryId: saved.id })
      return saved
    },
    'admin',
  )
  add(
    'GET',
    '/github',
    (c) => list(c, `select ${repos} from au_github where project_id in(select id from projects)`),
    'admin',
  )
  add(
    'POST',
    '/github',
    async (c) => {
      const data = parse(
        z.strictObject({
          projectId: id,
          repository: repo,
          tokenEnv: z
            .string()
            .regex(/^GITHUB_TOKEN(_[A-Z0-9_]+)?$/)
            .default('GITHUB_TOKEN'),
        }),
        c.body,
      )
      await project(c, data.projectId)
      githubToken(c, data.repository, data.tokenEnv)
      const saved = row(
        (
          await c.db.query(
            `insert into au_github(project_id,repository,token_env) values($1,$2,$3) on conflict do nothing returning ${repos}`,
            [data.projectId, data.repository, data.tokenEnv],
          )
        ).rows,
      )
      await c.event('github.bound', null, { githubId: saved.id, projectId: data.projectId })
      return saved
    },
    'admin',
  )
  for (const [name, table, fields] of [
    ['webhooks', 'au_hooks', hooks],
    ['github', 'au_github', repos],
  ] as const) {
    add(
      'PATCH',
      `/${name}/:id`,
      async (c) => {
        const enabled = parse(z.boolean(), c.body.enabled)
        const saved = row(
          (
            await c.db.query(
              `update ${table} set enabled=$2 where id=$1 and project_id in(select id from projects) returning ${fields}`,
              [param(c), enabled],
            )
          ).rows,
        )
        await c.event(`${name}.changed`, null, { id: saved.id, projectId: saved.projectId, enabled })
        return saved
      },
      'admin',
    )
  }
  add('POST', '/github/:id/sync', sync, 'admin')
  add('GET', '/github/:id/history', (c) =>
    list(
      c,
      `select * from au_snapshots where github_id=$1 and issue_id in(select id from issues) order by id desc limit 200`,
      [param(c)],
    ),
  )
}
