import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { navigation, type Snapshot } from '../../packages/runner-contracts/index.ts'
import { createAccounts } from './desktop-accounts.ts'
import { audit } from './desktop-audit.ts'
import { desktopBuild } from './desktop-build.ts'
import { desktopCore } from './desktop-core.ts'
import { createDistribution } from './desktop-distribution.ts'
import { createLifecycle } from './desktop-lifecycle.ts'
import { createPairing } from './desktop-pair.ts'
import { repositories } from './desktop-repositories.ts'
import { createResources } from './desktop-resources.ts'
import { createRuntime } from './desktop-runtime.ts'
import { serve } from './desktop-server.ts'
import type { DesktopConnection } from './desktop-store.ts'
import { openStore } from './desktop-store.ts'
import { createWorkspaces, sweepExpired } from './desktop-workspaces.ts'

export async function startDesktop(root: string, identifyPeer: Parameters<typeof serve>[2]) {
  let finish: () => Promise<void>
  let closing: Promise<void> | undefined
  const shutdown = () => (closing ??= stop(finish))
  const stop = await serve(
    root,
    () => {
      const store = openStore(root)
      const journal = audit(root)
      const lifecycle = createLifecycle(root)
      const resources = createResources(root)
      const pairing = createPairing(store)
      const distribution = createDistribution(root, { store, pendingResults: store.pendingResults })
      let verifying = false,
        draining = false
      let lastGui: number | undefined
      const boot = performance.now()
      const present = () => !lifecycle.appOnly() || (lastGui !== undefined && performance.now() - lastGui < 10000)
      const enabled = (connection?: DesktopConnection): boolean =>
        lifecycle.accepting() &&
        (present() || core.activeCount > 0) &&
        (!connection || !store.connectionPaused(connection))
      async function authenticate(action: string) {
        if (!process.execPath.endsWith('/Contents/MacOS/node') || verifying || process.platform !== 'darwin')
          return false
        verifying = true
        try {
          await promisify(execFile)(join(dirname(process.execPath), 'recover'), [action], {
            timeout: 27000,
            env: { PATH: '/usr/bin:/bin' },
          })
          return true
        } catch {
          return false
        } finally {
          verifying = false
        }
      }
      const core = desktopCore(
        store,
        async (review, challenge) => {
          const prompt =
            review.action === 'recover'
              ? 'recover'
              : `approve:${review.request.scope.agentId}${review.initialLimit === undefined ? '' : ` · 共享账号 / Shared account ${review.request.scope.accountId} · ${review.initialLimit} 次/天 / starts per day`} · ${review.grant.permissions.join(', ')} · ${review.grant.runId ?? 'all runs'} · ${review.grant.expiresAt === null ? 'no expiry' : new Date(review.grant.expiresAt).toISOString()}`
          return (await authenticate(prompt)) ? challenge : null
        },
        resources.backgroundLimit,
        (background, phase) => (phase === 'continue' || (!draining && enabled())) && resources.check(background, phase),
      )
      const { policy } = core
      const workspace = createWorkspaces(
        realpathSync(root),
        (): ReturnType<typeof runtime.publications> => runtime.publications(),
      )
      const shares = repositories(root, store, workspace, authenticate).catch(() => null)
      const runtime: ReturnType<typeof createRuntime> = createRuntime({
        shares,
        authenticate,
        root,
        accounts: createAccounts(store, authenticate),
        store,
        core,
        pairing,
        enabled,
        canStart: () => !draining && present(),
      })
      const lease = setInterval(() => {
        if (
          !present() &&
          performance.now() - (lastGui ?? boot) >= 15000 &&
          !core.activeCount &&
          !store.history().some((row) => row.state === 'unknown')
        ) {
          draining = true
          void shutdown()
        }
      }, 1000)
      lease.unref()
      let sweeping: Promise<void> | undefined
      const idle = () =>
        enabled() &&
        !draining &&
        !core.activeCount &&
        !store.pendingResults() &&
        policy.inspect().mode === 'ready' &&
        !store.history().some((row) => row.state === 'unknown')
      const maintenance = setInterval(() => {
        sweeping ??= sweepExpired(workspace, idle)
          .catch(() => {})
          .finally(() => {
            sweeping = undefined
          })
      }, 3600000)
      maintenance.unref()
      finish = async () => {
        draining = true
        clearInterval(lease)
        clearInterval(maintenance)
        await sweeping
        await runtime.close()
        lifecycle.close()
        journal.close()
        store.close()
      }
      function identity(c: DesktopConnection) {
        return createHash('sha256').update(c.secretRef).digest('hex')
      }
      let hint: { value: z.infer<typeof navigation>; expires: number } | undefined
      function unique(alias: unknown) {
        const matches = store
          .connections()
          .filter((row) => row.alias === alias || row.deviceId === alias || identity(row) === alias)
        if (matches.length !== 1) throw Error(matches.length ? 'BUSY' : 'MISSING')
        return matches[0]!
      }
      return journal.wrap(async (method, input, peer) => {
        if (peer === 'gui') lastGui = performance.now()
        let data: unknown
        if (method === 'navigate') {
          if (peer === 'cli') {
            const value = navigation.parse(input)
            if (value.page === 'history' && !store.history().some((row) => row.id === value.run)) throw Error('MISSING')
            hint = { value, expires: Date.now() + 30000 }
          } else {
            data =
              hint && hint.expires > Date.now() && hint.value.page === z.object({ page: z.string() }).parse(input).page
                ? hint.value
                : null
            if (data) hint = undefined
          }
        }
        if (method === 'drain') draining = z.boolean().parse(input)
        if (method === 'runtime') data = (await runtime.catalog(input)) ?? (await runtime.handle(input))
        if (method === 'lifecycle') data = lifecycle.handle(input)
        if (method === 'workspace') {
          const repo = await shares
          if (!repo) throw Error('SHARES_UNAVAILABLE')
          data = await repo.handle(input)
        }
        if (method === 'distribution') data = await distribution(input)
        if (method === 'resources') {
          if (z.object({ action: z.literal('limit') }).safeParse(input).success && !(await authenticate('limit')))
            throw Error('DENIED')
          data = await resources.handle(input, policy.setLimit)
        }
        if (method === 'pair') {
          if (peer === 'cli') {
            const parsed = z
              .strictObject({ action: z.literal('disconnect'), alias: z.string().min(1), identity: z.hash('sha256') })
              .parse(input)
            const c = unique(parsed.alias)
            if (identity(c) !== parsed.identity) throw Error('CHANGED')
            data = z.object({ revocationConfirmed: z.boolean() }).parse(
              await pairing.handle({
                action: 'disconnect',
                baseUrl: c.baseUrl,
                workspace: c.workspace,
                deviceId: c.deviceId,
                confirmed: true,
              }),
            ).revocationConfirmed
          } else if (peer === 'gui' && z.object({ action: z.literal('personal') }).safeParse(input).success)
            data = await runtime.personal(input)
          else data = await pairing.gui(input)
        }
        if ((method === 'pause' || method === 'resume') && input != null) {
          const connection = unique(input)
          store.pauseConnection(connection, method === 'pause')
          data = { paused: store.connectionPaused(connection) }
        } else if ((method === 'pause' || method === 'resume') && store.paused() !== (method === 'pause')) {
          policy[method]()
          if (policy.inspect().mode === 'stopped') throw Error('STOPPED')
        }
        if (method === 'emergency-stop') {
          core.emergencyStop()
        }
        if (method === 'recover' && !(await policy.recover())) throw Error('NOT_CONFIRMED')
        if (['workspace', 'lifecycle', 'pair', 'pause'].includes(method)) runtime.reconcile()
        const tools = method === 'tools' ? (await runtime.registry()).ready : undefined
        const { mode, requests } = policy.inspect()
        const result: Snapshot = {
          pid: process.pid,
          buildId: desktopBuild,
          data,
          lifecycle: {
            step: lifecycle.step(),
            appOnly: lifecycle.appOnly(),
            muted: resources.muted(),
            accepting: !draining && present() && enabled() && mode === 'ready',
            blocked: lifecycle.blocked(),
            draining,
            active: core.activeCount,
          },
          paused: mode !== 'ready',
          mode,
          deliveries: store.pendingResults(),
          pending: requests.filter((row) => row.decision.status === 'pending').length,
          spaces: store.connections().map((c) => ({
            alias: c.alias,
            connected: runtime.connected(c),
            purpose: c.purpose,
            paused: store.connectionPaused(c),
            identity: identity(c),
          })),
          history: store
            .history()
            .map((row) => ({ id: String(row.id), started: Number(row.started), state: String(row.state) })),
        }
        if (tools) result.tools = tools
        if (method === 'doctor')
          result.diagnostics = {
            platform: process.platform,
            architecture: process.arch,
            node: process.version,
            uptimeSeconds: Math.floor(process.uptime()),
            rssBytes: process.memoryUsage.rss(),
          }
        return result
      })
    },
    identifyPeer,
  )
  return shutdown
}
