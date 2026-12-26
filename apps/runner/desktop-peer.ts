import { spawn } from 'node:child_process'
import type { Socket } from 'node:net'
import { dirname, join } from 'node:path'

export function identifyPeer(socket: Socket): Promise<'gui' | 'cli' | 'denied'> {
  const dir = dirname(process.execPath)
  if (process.platform !== 'darwin' || !dir.endsWith('/Contents/MacOS')) return Promise.resolve('denied')
  return new Promise((resolve) => {
    const probe = spawn(join(dir, 'peer'), [join(dir, 'runner'), process.execPath], {
      stdio: ['ignore', 'pipe', 'ignore', socket],
      timeout: 1500,
      env: {},
    })
    let value = ''
    probe.stdout?.on('data', (chunk) => {
      value += chunk
    })
    probe.once('error', () => resolve('denied'))
    probe.once('close', (code) =>
      resolve(code !== 0 ? 'denied' : value === 'gui\n' ? 'gui' : value === 'cli\n' ? 'cli' : 'denied'),
    )
  })
}
