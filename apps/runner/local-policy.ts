import { randomUUID } from 'node:crypto'
import { z } from 'zod'

const week = 7 * 86400000
const time = z.int().nonnegative()
const permission = z.enum([
  'device',
  'tool',
  'account',
  'model',
  'read',
  'isolatedWrite',
  'work',
  'originalWrite',
  'command',
  'network',
  'mcp',
  'extension',
  'background',
  'schedule',
  'external',
])
const permissions = z
  .array(permission)
  .nonempty()
  .refine((items) => new Set(items).size === items.length)
// The service resolves opaque IDs. Rotate basisId on changes to resources, limits, source or configuration.
const scope = z.strictObject({
  serviceId: z.uuid(),
  spaceId: z.uuid(),
  botId: z.uuid(),
  agentId: z.uuid(),
  profileId: z.uuid(),
  accountId: z.uuid(),
  projectId: z.uuid().nullable(),
  directoryId: z.uuid().nullable(),
  basisId: z.uuid(),
})
const grant = z.strictObject({ permissions, expiresAt: time.nullable(), runId: z.uuid().nullable() })
const decision = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('pending') }),
  z.strictObject({ status: z.literal('approved'), at: time, grant }),
  z.strictObject({ status: z.enum(['denied', 'withdrawn', 'revoked', 'expired']), at: time }),
])
const request = z
  .strictObject({ id: z.uuid(), scope, permissions, tasks: z.array(z.uuid()).nonempty(), submittedAt: time, decision })
  .refine((row) => {
    const d = row.decision
    return (
      d.status !== 'approved' ||
      (d.at >= row.submittedAt &&
        d.at < row.submittedAt + week &&
        d.grant.permissions.every((p) => row.permissions.includes(p)) &&
        (d.grant.expiresAt === null || d.grant.expiresAt > d.at))
    )
  })
const snapshot = z
  .strictObject({
    version: z.literal(1),
    mode: z.enum(['ready', 'paused', 'stopped']),
    epoch: z.uuid(),
    requests: z.array(request),
  })
  .refine((s) => new Set(s.requests.map((r) => r.id)).size === s.requests.length)
export type LocalPolicyState = z.infer<typeof snapshot>
export type LocalScope = z.infer<typeof scope>
export type LocalPermission = z.infer<typeof permission>
export type LocalGrant = z.infer<typeof grant>
type Review =
  { action: 'approve'; request: z.infer<typeof request>; grant: LocalGrant } | { action: 'recover'; epoch: string }

export interface LocalPolicyPersistence {
  // Single service writer. Return null only for a new installation. Atomically replace or throw.
  load(): unknown
  save(state: LocalPolicyState): undefined
}

export function createLocalPolicy(
  store: LocalPolicyPersistence,
  // Trusted local GUI adapter verifies the user and returns the fresh challenge only on success.
  verify: (review: Review, challenge: string) => Promise<string | null>,
  now: () => number = Date.now,
) {
  const loaded = store.load()
  let state: LocalPolicyState =
    loaded === null ? { version: 1, mode: 'ready', epoch: randomUUID(), requests: [] } : snapshot.parse(loaded)
  let dirty = false
  function persist() {
    dirty = true
    store.save(structuredClone(state))
    dirty = false
  }
  function update(change: (next: LocalPolicyState) => void) {
    const next = structuredClone(state)
    change(next)
    // A failed approval or recovery must never enable access in memory.
    store.save(structuredClone(next))
    state = next
  }
  function refresh() {
    const at = time.parse(now())
    for (const row of state.requests) {
      const d = row.decision
      const until = d.status === 'pending' ? row.submittedAt + week : d.status === 'approved' ? d.grant.expiresAt : null
      if (until !== null && at >= until) {
        row.decision = { status: 'expired', at: until }
        dirty = true
      }
    }
    if (dirty) persist()
    return at
  }
  function find(id: string) {
    return state.requests.find((row) => row.id === id)
  }
  async function confirmed(review: Review) {
    const nonce = randomUUID()
    return (await verify(structuredClone(review), nonce)) === nonce
  }
  return {
    inspect() {
      refresh()
      return structuredClone(state)
    },
    submit(target: LocalScope, wanted: LocalPermission[], taskId: string) {
      const parsed = scope.parse(target),
        list = permissions.parse(wanted).sort(),
        task = z.uuid().parse(taskId)
      const submittedAt = refresh()
      const existing = state.requests.find(
        (r) =>
          JSON.stringify(r.scope) === JSON.stringify(parsed) &&
          r.permissions.join() === list.join() &&
          (r.decision.status === 'pending' || r.tasks.includes(task)),
      )
      if (existing) {
        if (!existing.tasks.includes(task))
          update((next) => next.requests.find((r) => r.id === existing.id)!.tasks.push(task))
        return existing.id
      }
      const id = randomUUID()
      update((next) =>
        next.requests.push({
          id,
          scope: parsed,
          permissions: list,
          tasks: [task],
          submittedAt,
          decision: { status: 'pending' },
        }),
      )
      return id
    },
    async approve(id: string, proposed: LocalGrant) {
      const allowed = grant.parse(proposed)
      const start = refresh(),
        row = find(id)
      if (
        row?.decision.status !== 'pending' ||
        allowed.permissions.some((p) => !row.permissions.includes(p)) ||
        (allowed.expiresAt !== null && allowed.expiresAt <= start)
      )
        return false
      const epoch = state.epoch
      if (!(await confirmed({ action: 'approve', request: row, grant: allowed }))) return false
      const at = refresh()
      if (
        epoch !== state.epoch ||
        find(id)?.decision.status !== 'pending' ||
        find(id)?.tasks.length !== row.tasks.length ||
        at < row.submittedAt ||
        at >= row.submittedAt + week ||
        (allowed.expiresAt !== null && at >= allowed.expiresAt)
      )
        return false
      update((next) => {
        next.requests.find((r) => r.id === id)!.decision = { status: 'approved', at, grant: allowed }
      })
      return true
    },
    async approveBackground(id: string) {
      const start = refresh()
      const row = find(id)
      if (row?.decision.status !== 'approved' || !row.permissions.includes('background')) return false
      const { grant, at } = row.decision
      if (start < at || !grant.permissions.includes('work') || grant.permissions.includes('background')) return false
      const extended: LocalGrant = { ...grant, permissions: [...grant.permissions, 'background'] }
      const epoch = state.epoch
      if (!(await confirmed({ action: 'approve', request: row, grant: extended }))) return false
      const now = refresh()
      if (state.epoch !== epoch || now < start || find(id) !== row || row.decision.status !== 'approved') return false
      update((next) => {
        const decision = next.requests.find((r) => r.id === id)!.decision
        if (decision.status === 'approved') decision.grant = extended
      })
      return true
    },
    close(id: string, status: 'denied' | 'withdrawn' | 'revoked') {
      z.enum(['denied', 'withdrawn', 'revoked']).parse(status)
      const at = refresh(),
        row = find(id)
      if (!row) return false
      if (row.decision.status === status) return true
      if (row.decision.status !== 'pending' && !(status === 'revoked' && row.decision.status === 'approved'))
        return false
      row.decision = { status, at }
      persist()
      return true
    },
    // Recheck before each call and result submission. Capture epoch at admission, never refresh it on resume.
    allows(
      id: string,
      target: LocalScope,
      required: LocalPermission[],
      runId: string,
      epoch: string,
      phase: 'start' | 'continue',
    ) {
      if (state.mode === 'stopped' || state.epoch !== epoch || (state.mode === 'paused' && phase !== 'continue'))
        return false
      const at = refresh(),
        row = find(id),
        d = row?.decision
      if (
        !row ||
        d?.status !== 'approved' ||
        at < d.at ||
        JSON.stringify(scope.parse(target)) !== JSON.stringify(row.scope)
      )
        return false
      return (
        (d.grant.runId === null || d.grant.runId === runId) &&
        permissions.parse(required).every((p) => d.grant.permissions.includes(p))
      )
    },
    pause() {
      if (state.mode === 'ready') {
        state.mode = 'paused'
        persist()
      }
    },
    resume() {
      if (state.mode === 'paused')
        update((next) => {
          next.mode = 'ready'
        })
    },
    emergencyStop() {
      state.mode = 'stopped'
      state.epoch = randomUUID()
      persist()
    },
    async recover() {
      const { epoch } = state
      if (state.mode !== 'stopped' || !(await confirmed({ action: 'recover', epoch }))) return false
      refresh()
      if (state.mode !== 'stopped' || state.epoch !== epoch) return false
      update((next) => {
        next.mode = 'ready'
        next.epoch = randomUUID()
      })
      return true
    },
  }
}
