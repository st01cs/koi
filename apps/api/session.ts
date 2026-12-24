import { betterAuth } from 'better-auth'
import { fromNodeHeaders } from 'better-auth/node'
import type { FastifyRequest, FastifyReply } from 'fastify'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { authConfig, pool } from './config.ts'
import { context, fail, type Context } from './core.ts'
import { actorColumns, digest } from './routes.ts'
import type { Actor, Workspace, Me } from '../../packages/contracts/index.ts'
const auth = betterAuth({ ...authConfig, database: pool })
type Identity = { id: string; name: string; space?: string; readOnly?: boolean }
export async function identity(req: FastifyRequest): Promise<Identity> {
  const header = req.headers.authorization
  if (header) {
    if (!header.startsWith('Bearer ')) fail(401, 'UNAUTHORIZED')
    const token = (
      await pool.query('select * from credentials where agent_active(actor_id) and digest=$1 and expires_at>now()', [
        digest(header.slice(7)),
      ])
    ).rows[0]
    if (!token) fail(401, 'INVALID_CREDENTIAL')
    if (token.scope.startsWith('run:')) {
      const path = req.routeOptions.url
      if (
        req.method !== 'POST' ||
        !path ||
        !/^\/api\/v2\/runs\/:id\/(heartbeat|checkpoint|submit|cancel|finish)$/.test(path) ||
        token.scope !== 'run:' + (req.params as { id: string }).id
      )
        fail(403, 'RUN_SCOPE_DENIED')
    }
    return { id: token.actor_id, space: token.space_id, name: '', readOnly: token.scope === 'read' }
  }
  const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) })
  if (!session) fail(401, 'UNAUTHORIZED')
  return session.user
}
async function mySpaces(user: Identity) {
  return (
    await pool.query<Workspace>(
      'select m.*,s.bot_model as "botModel" from memberships($1) m join spaces s using(id) where ($2::uuid is null or id=$2)',
      [user.id, user.space],
    )
  ).rows
}
export async function transaction<T>(handler: (db: PoolClient) => Promise<T>) {
  const db = await pool.connect()
  try {
    await db.query('begin')
    const result = await handler(db)
    await db.query('commit')
    return result
  } catch (err) {
    await db.query('rollback')
    throw err
  } finally {
    db.release()
  }
}
export async function scope(db: PoolClient, space: string, user: string) {
  await db.query(`select set_config('app.workspace_id',$1,true),set_config('app.actor_id',$2,true)`, [space, user])
}
export async function tenant(db: PoolClient, user: Identity, space: string): Promise<Context> {
  if (user.space && user.space !== space) fail(403, 'WORKSPACE_DENIED')
  await scope(db, z.uuid().parse(space), user.id)
  const actor = (
    await db.query<Actor>(`select ${actorColumns} from members where actor_id=$1 and status='active'`, [user.id])
  ).rows[0]
  if (!actor) fail(403, 'WORKSPACE_DENIED')
  const { name, bot_model: botModel } = (await db.query('select name,bot_model from spaces where id=tenant()')).rows[0]
  if (botModel && actor.type === 'agent') fail(403, 'LEGACY_IDENTITY_DISABLED')
  return context(db, actor, { id: space, name, role: actor.role, botModel })
}
export async function me(user: Identity, selected?: string): Promise<Me> {
  const workspaces = await mySpaces(user)
  const workspace = workspaces.find((s) => s.id === selected) ?? workspaces[0] ?? null
  if (!workspace && user.space) fail(403, 'WORKSPACE_DENIED')
  const actor: Actor = workspace
    ? await transaction(async (db) => (await tenant(db, user, workspace.id)).actor)
    : { id: user.id, name: user.name, role: 'none', status: 'active', capabilities: [], type: 'human' }
  return { actor, workspace, workspaces }
}
export async function authenticate(req: FastifyRequest, reply: FastifyReply, action: 'login' | 'register' | 'logout') {
  const headers = fromNodeHeaders(req.headers)
  headers.delete('origin')
  headers.delete('referer')
  if (action === 'logout') {
    const out = await auth.api.signOut({ headers, asResponse: true })
    reply.header('set-cookie', out.headers.getSetCookie())
    return { ok: true }
  }
  const { email, password, name } = z
    .object({
      email: z.email(),
      password: z.string().min(8).max(128),
      name: z.string().trim().min(1).max(140).optional(),
    })
    .parse(req.body)
  const out =
    action === 'register'
      ? await auth.api.signUpEmail({ body: { email, password, name: name ?? email.split('@')[0]! }, asResponse: true })
      : await auth.api.signInEmail({ body: { email, password }, asResponse: true })
  if (!out.ok) fail(action === 'register' ? 400 : 401, action === 'register' ? 'REGISTRATION_FAILED' : 'INVALID_LOGIN')
  reply.header('set-cookie', out.headers.getSetCookie())
  return me((await out.json()).user)
}
export async function newSpace(user: Identity, body: unknown, botModel = false) {
  if (user.space) fail(403, 'SESSION_REQUIRED')
  const { name } = z.object({ name: z.string().trim().min(1).max(140) }).parse(body)
  return transaction(async (db) => {
    const row = (await db.query('insert into spaces(name,bot_model) values($1,$2) returning *', [name, botModel]))
      .rows[0]
    await scope(db, row.id, user.id)
    if (botModel) {
      await db.query(`insert into members(actor_id,name,type,role) values ($1,$2,'human','admin')`, [
        user.id,
        user.name,
      ])
      const { actor_id: id } = (
        await db.query(`insert into members(name,type,role) values ('Automation','bot','member') returning actor_id`)
      ).rows[0]
      await db.query(`insert into bots(actor_id,kind,username,state) values ($1,'automation','automation','active')`, [
        id,
      ])
      await db.query(
        `insert into actor_handles(actor_id,username) values ($1,'automation'),($2,'user-'||left($2::uuid::text,12))`,
        [id, user.id],
      )
    } else
      await db.query(
        `insert into members(actor_id,name,type,role) values($1,$2,'human','admin'),($3,'System','agent','admin')`,
        [user.id, user.name, row.system_id],
      )
    await (await tenant(db, user, row.id)).event('workspace.created')
    return { id: row.id, name, role: 'admin', botModel }
  })
}
