import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { request } from '../../packages/runner-client/index.ts'
import { startDesktop } from './desktop-service.ts'

it('persists sanitized audit records and forwards only one validated destination across the GUI boundary', async () => {
  const root = mkdtempSync('/tmp/koi-service-')
  let role: 'gui' | 'cli' = 'cli'
  const start = () => startDesktop(root, async () => role)
  const socket = join(root, 'control.sock')
  const hint = { page: 'spaces', server: 'https://synthetic.invalid' }
  const secret = randomUUID()
  let stop = await start()
  try {
    await expect(
      request(socket, 'navigate', { ...hint, server: `https://${secret}@synthetic.invalid` }),
    ).rejects.toThrow()
    await request(socket, 'navigate', hint)
    role = 'gui'
    expect((await request(socket, 'navigate', { page: 'spaces' })).data).toEqual(hint)
    expect((await request(socket, 'navigate', { page: 'spaces' })).data).toBeNull()
    await expect(request(socket, 'runtime', { action: 'addAccount', token: secret })).rejects.toThrow()
    await request(socket, 'pause')
    await stop()
    stop = await start()
    const state = await request(socket, 'logs')
    expect(state.paused).toBe(true)
    expect(state.events?.map((e) => [e.action, e.outcome])).toEqual([
      ['started', 'ok'],
      ['addAccount', 'failed'],
      ['pause', 'ok'],
      ['started', 'ok'],
    ])
    expect(readFileSync(join(root, 'audit.sqlite')).includes(secret)).toBe(false)
  } finally {
    await stop()
    rmSync(root, { recursive: true })
  }
})
