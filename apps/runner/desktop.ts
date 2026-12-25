import { execFile } from 'node:child_process'
import { dirname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import type { Snapshot } from '../../packages/runner-contracts/index.ts'
import { desktopCli } from './desktop-cli.ts'
import { desktopCore } from './desktop-core.ts'
import { serve } from './desktop-server.ts'
import { openStore } from './desktop-store.ts'
import { scanTools } from './tool-catalog.ts'

async function main() {
  const root = process.env.KOI_PREVIEW_HOME
  const action = process.argv[2]
  if (action === 'version') return console.log('koi Runner 0.0.1 development · IPC 1')
  if (!root || !isAbsolute(root) || process.argv.length !== 3) throw Error()
  if (action !== 'serve') return desktopCli(root, action!)
  process.umask(0o077)
  const store = openStore(root)
  const events: NonNullable<Snapshot['events']> = [{ at: new Date().toISOString(), action: 'started' }]
  const stop = await serve(root, () => {
    let verifying = false
    const core = desktopCore(store, async (review, challenge) => {
      if (
        !process.execPath.endsWith('/Contents/MacOS/node') ||
        review.action !== 'recover' ||
        verifying ||
        process.platform !== 'darwin'
      )
        return null
      verifying = true
      try {
        await promisify(execFile)(join(dirname(process.execPath), 'recover'), [], {
          timeout: 27000,
          env: { PATH: '/usr/bin:/bin' },
        })
        return challenge
      } catch {
        return null
      } finally {
        verifying = false
      }
    })
    const { policy } = core
    return async (method) => {
      if ((method === 'pause' || method === 'resume') && store.paused() !== (method === 'pause')) {
        policy[method]()
        if (policy.inspect().mode === 'stopped') throw Error('STOPPED')
        events.push({ at: new Date().toISOString(), action: method })
      }
      if (method === 'emergency-stop') {
        core.emergencyStop()
        events.push({ at: new Date().toISOString(), action: method })
      }
      if (method === 'recover' && !(await policy.recover())) throw Error('NOT_CONFIRMED')
      if (events.length > 100) events.shift()
      const tools = method === 'tools' ? await scanTools() : undefined
      const { mode, requests } = policy.inspect()
      const result: Snapshot = {
        pid: process.pid,
        paused: mode !== 'ready',
        mode,
        pending: requests.filter((row) => row.decision.status === 'pending').length,
        spaces: store.connections().map(({ alias, purpose }) => ({ alias, purpose })),
        history: store
          .history()
          .map((row) => ({ id: String(row.id), started: Number(row.started), state: String(row.state) })),
      }
      if (tools) result.tools = tools
      if (method === 'logs') result.events = events
      if (method === 'doctor')
        result.diagnostics = {
          platform: process.platform,
          architecture: process.arch,
          node: process.version,
          uptimeSeconds: Math.floor(process.uptime()),
          rssBytes: process.memoryUsage.rss(),
        }
      return result
    }
  })
  const shutdown = async () => {
    process.off('SIGTERM', shutdown)
    process.off('SIGINT', shutdown)
    await stop()
    store.close()
  }
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
}
main().catch(() => {
  console.error('Runner unavailable. Check KOI_PREVIEW_HOME, permissions, service and protocol.')
  process.exitCode = 1
})
