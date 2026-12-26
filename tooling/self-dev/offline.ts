import { spawn } from 'node:child_process'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sandbox } from '../../apps/runner/engine-sandbox.ts'

// Only the trusted supervisor chooses the endpoint. Candidate arguments never become policy text.
export async function isolated(
  tree: string,
  binary: string,
  args: string[],
  { candidatePort, timeout = 60000 }: { candidatePort?: number; timeout?: number } = {},
) {
  const cwd = await realpath(tree)
  const home = await realpath(await mkdtemp(join(tmpdir(), 'koi-offline-')))
  try {
    const cmd = sandbox(binary, args, home, cwd)
    // Tighten the launch policy before exec. macOS refuses a second sandbox inside the first.
    if (
      process.platform === 'darwin' &&
      cmd.binary === '/usr/bin/sandbox-exec' &&
      cmd.args[0] === '-p' &&
      cmd.args[1]?.startsWith('(version 1)(deny default)')
    ) {
      cmd.args[1] += '(deny network-outbound)(deny signal (target others))'
      if (candidatePort !== undefined) {
        if (!Number.isInteger(candidatePort) || candidatePort < 1024 || candidatePort > 65535)
          throw Error('INVALID_PORT')
        cmd.args[1] += `(allow network-outbound (remote tcp "localhost:${candidatePort}"))`
      }
    } else if (
      process.platform === 'linux' &&
      candidatePort === undefined &&
      cmd.binary === '/usr/bin/bwrap' &&
      cmd.args.includes('--unshare-all') &&
      cmd.args.includes('--share-net')
    ) {
      cmd.args.splice(cmd.args.indexOf('--share-net'), 1)
    } else throw Error('OFFLINE_UNAVAILABLE')
    return await new Promise<{ exit: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      const child = spawn(cmd.binary, cmd.args, {
        cwd,
        detached: true,
        stdio: 'ignore',
        env: { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin', LANG: 'C' },
      })
      const stop = () => {
        if (child.pid)
          try {
            process.kill(-child.pid, 'SIGKILL')
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e
          }
      }
      const timer = setTimeout(stop, timeout)
      child.once('error', (e) => {
        clearTimeout(timer)
        reject(e)
      })
      child.once('exit', (exit, signal) => {
        clearTimeout(timer)
        stop()
        resolve({ exit, signal })
      })
    })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}
