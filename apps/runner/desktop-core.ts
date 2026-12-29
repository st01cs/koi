import type { DesktopStore } from './desktop-store.ts'
import { createLocalPolicy, type LocalPermission, type LocalScope } from './local-policy.ts'

type Admission = { id: string; approval: string; scope: LocalScope; permissions: LocalPermission[]; deadline: number }
export function desktopCore(
  store: DesktopStore,
  verify: Parameters<typeof createLocalPolicy>[1],
  backgroundLimit: (account: string) => number | null = () => 0,
  admit: (background: boolean, phase: 'start' | 'continue', scope: LocalScope) => boolean = () => true,
) {
  store.recoverRuns()
  store.inspectGroups()
  const policy = createLocalPolicy(store.policy, verify, Date.now, backgroundLimit)
  if (store.paused()) policy.pause()
  const active = new Map<string, { controller: AbortController; continuingBackground: (approval: string) => boolean }>()
  function cancel(id: string) {
    active.get(id)?.controller.abort()
  }
  function backgroundStatus(scope: LocalScope) {
    const limit = policy.backgroundLimit(scope.accountId),
      used = store.usage(scope.accountId),
      resources = admit(true, 'start', scope)
    const reason =
      limit === 0
        ? 'BACKGROUND_QUOTA_ZERO'
        : used >= limit
          ? 'BACKGROUND_QUOTA_EXHAUSTED'
          : !resources
            ? 'BACKGROUND_RESOURCE_BLOCKED'
            : null
    return { limit, used, resources, reason } as const
  }
  return {
    policy,
    backgroundStatus,
    cancel,
    foregroundEligible(scope: LocalScope) {
      return admit(false, 'start', scope)
    },
    continuingBackground(approval: string) {
      return Array.from(active.values()).some((task) => task.continuingBackground(approval))
    },
    get activeCount() {
      return active.size
    },
    emergencyStop() {
      try {
        policy.emergencyStop()
      } finally {
        for (const task of active.values()) task.controller.abort()
      }
    },
    async execute<T>(
      input: Admission,
      run: (signal: AbortSignal) => Promise<T>,
      seal?: (result: T) => { destination: string; body: Uint8Array },
    ) {
      const { id, approval, scope, permissions, deadline: requested } = structuredClone(input)
      if (!Number.isSafeInteger(requested)) throw Error('DENIED')
      const deadline = Math.min(requested, Date.now() + 3600000)
      const { epoch } = policy.inspect()
      const allowed = (phase: 'start' | 'continue') =>
        deadline > Date.now() &&
        admit(permissions.includes('background'), phase, scope) &&
        policy.allows(approval, scope, permissions, id, epoch, phase)
      if (!allowed('start')) throw Error('DENIED')
      if (active.size >= 1) throw Error('BUSY')
      const background = permissions.includes('background')
        ? { account: scope.accountId, limit: policy.backgroundLimit(scope.accountId) }
        : undefined
      if (!store.beginRun(id, background)) throw Error('REPLAY')
      const controller = new AbortController()
      active.set(id, {
        controller,
        continuingBackground: (target) =>
          !!background && target === approval && !controller.signal.aborted && allowed('continue'),
      })
      const monitor = setInterval(() => {
        try {
          if (!allowed('continue')) controller.abort()
        } catch {
          controller.abort()
        }
      }, 100)
      let delivery: { destination: string; body: Uint8Array } | undefined
      let state: 'completed' | 'failed' | 'cancelled' = 'failed'
      try {
        const result = await run(controller.signal)
        if (!allowed('continue')) controller.abort()
        controller.signal.throwIfAborted()
        delivery = seal?.(result)
        state = 'completed'
        return result
      } finally {
        clearInterval(monitor)
        active.delete(id)
        if (controller.signal.aborted) state = 'cancelled'
        store.finishRun(id, state, delivery)
      }
    },
  }
}
