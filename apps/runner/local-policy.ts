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
  .strictObject({
    id: z.uuid(),
    inheritedFrom: z.uuid().optional(),
    scope,
    permissions,
    tasks: z.array(z.uuid()).nonempty(),
    submittedAt: time,
    decision,
  })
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
const dailyLimit = z.int().min(0).max(10000)
const trust = z.strictObject({
  id: z.uuid(),
  connection: z.uuid(),
  tool: z.uuid(),
  account: z.uuid(),
  work: z.boolean(),
  background: z.boolean(),
  since: time,
})
const snapshot = z
  .strictObject({
    version: z.literal(1),
    mode: z.enum(['ready', 'paused', 'stopped']),
    epoch: z.uuid(),
    requests: z.array(request),
    personal: z.array(trust).optional(),
    limits: z.record(z.uuid(), dailyLimit).optional(),
  })
  .refine((s) => new Set(s.requests.map((r) => r.id)).size === s.requests.length)
export type LocalPolicyState = z.infer<typeof snapshot>
export type LocalScope = z.infer<typeof scope>
export type LocalPermission = z.infer<typeof permission>
export type LocalGrant = z.infer<typeof grant>
type Review =
  | { action: 'approve'; request: z.infer<typeof request>; grant: LocalGrant; initialLimit?: number }
  | { action: 'recover'; epoch: string }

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
  legacyLimit: (account: string) => number | null = () => 0,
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
  // Keep the grant and account cap in one durable snapshot. Explicit zero masks a legacy cap.
  function backgroundLimit(account: string) {
    const legacy = legacyLimit(account)
    return legacy === null ? null : (state.limits?.[account] ?? legacy)
  }
  function revoke(next: LocalPolicyState, id: string, at: number) {
    next.personal = next.personal?.filter((t) => t.id !== id) ?? []
    for (const row of next.requests)
      if (row.inheritedFrom === id && row.decision.status === 'approved') row.decision = { status: 'revoked', at }
  }
  return {
    async trustPersonal(
      input: Omit<z.infer<typeof trust>, 'id' | 'since'>,
      limit: number,
      confirm: () => Promise<boolean>,
    ) {
      const before = state
      const { account, background, work } = input
      if (
        state.mode !== 'ready' ||
        state.personal?.some((t) => t.connection === input.connection) ||
        (background && (!work || !dailyLimit.positive().safeParse(limit).success)) ||
        (!background && limit !== 0)
      )
        return false
      const cap = backgroundLimit(account)
      if (background && (cap === null || (cap !== 0 && cap !== limit))) return false
      if (!(await confirm()) || before !== state || state.mode !== 'ready' || backgroundLimit(account) !== cap)
        return false
      const entry = trust.parse({ ...input, id: randomUUID(), since: refresh() })
      update((next) => {
        next.personal ??= []
        next.personal.push(entry)
        if (background && cap === 0) {
          next.limits ??= {}
          next.limits[account] = limit
        }
      })
      return true
    },
    inherited(id: string) {
      return !!find(id)?.inheritedFrom
    },
    revokePersonal(id: string) {
      const at = refresh()
      update((next) => revoke(next, id, at))
    },
    backgroundLimit(account: string) {
      return backgroundLimit(account) ?? 0
    },
    setLimit(account: string, limit: number) {
      update((next) => {
        next.limits ??= {}
        next.limits[z.uuid().parse(account)] = dailyLimit.parse(limit)
      })
    },
    inspect() {
      refresh()
      return structuredClone(state)
    },
    submit(
      target: LocalScope,
      wanted: LocalPermission[],
      taskId: string,
      origin?: { connection: string; tool: string; created: number },
    ) {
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
      const source =
        origin &&
        state.mode === 'ready' &&
        !parsed.directoryId &&
        !parsed.projectId &&
        !state.requests.some((r) => r.scope.agentId === parsed.agentId) &&
        state.personal?.find(
          (t) =>
            t.connection === origin.connection &&
            t.tool === origin.tool &&
            t.account === parsed.accountId &&
            t.since < origin.created &&
            origin.created <= submittedAt &&
            list.every(
              (p) =>
                ['device', 'tool', 'account', 'model', 'read', 'isolatedWrite', 'command', 'network'].includes(p) ||
                (p === 'work' && t.work) ||
                (p === 'background' && t.background),
            ),
        )
      const id = randomUUID()
      update((next) =>
        next.requests.push({
          id,
          scope: parsed,
          permissions: list,
          tasks: [task],
          submittedAt,
          ...(source && { inheritedFrom: source.id }),
          decision: source
            ? { status: 'approved', at: submittedAt, grant: { permissions: list, expiresAt: null, runId: null } }
            : { status: 'pending' },
        }),
      )
      return id
    },
    async approve(id: string, proposed: LocalGrant, initialLimit?: number, current = () => true) {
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
      const account = row.scope.accountId
      const combined = initialLimit !== undefined
      if (
        combined &&
        (state.mode !== 'ready' ||
          !dailyLimit.positive().safeParse(initialLimit).success ||
          !allowed.permissions.includes('work') ||
          !allowed.permissions.includes('background') ||
          backgroundLimit(account) !== 0)
      )
        return false
      if (
        !current() ||
        !(await confirmed({ action: 'approve', request: row, grant: allowed, ...(combined && { initialLimit }) }))
      )
        return false
      const at = refresh()
      if (
        !current() ||
        at < start ||
        (combined && (state.mode !== 'ready' || find(id) !== row || backgroundLimit(account) !== 0)) ||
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
        if (combined) {
          next.limits ??= {}
          next.limits[account] = initialLimit
        }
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
      for (const entry of state.personal ?? []) revoke(state, entry.id, now())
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
