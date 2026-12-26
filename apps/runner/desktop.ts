import { isAbsolute } from 'node:path'
import { desktopCli } from './desktop-cli.ts'
import { identifyPeer } from './desktop-peer.ts'
import { startDesktop } from './desktop-service.ts'

async function main() {
  const root = process.env.KOI_PREVIEW_HOME
  const action = process.argv[2]

  if (!root || !isAbsolute(root)) throw Error()
  if (action !== 'serve') return desktopCli(root, action ?? 'help')
  process.umask(0o077)
  const stop = await startDesktop(root, identifyPeer)
  const shutdown = async () => {
    process.off('SIGTERM', shutdown)
    process.off('SIGINT', shutdown)
    await stop()
  }
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
}
main().catch((error) => {
  console.error('Runner unavailable. Check KOI_PREVIEW_HOME, permissions, service and protocol.')
  process.exitCode =
    error?.message === 'MISSING'
      ? 4
      : error?.message === 'BUSY'
        ? 7
        : error?.message === 'UNAVAILABLE'
          ? 3
          : error?.message === 'DENIED'
            ? 5
            : error?.message === 'TIMEOUT'
              ? 8
              : 1
})
