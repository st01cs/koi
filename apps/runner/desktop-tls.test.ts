import { execFileSync } from 'node:child_process'
import { randomUUID, X509Certificate } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { Client } from '../../packages/sdk/index.ts'
import { createPairing } from './desktop-pair.ts'
import { openStore } from './desktop-store.ts'
import { desktopTransport } from './desktop-tls.ts'

test('desktop verifies the private root before pairing, scopes it to one origin and restores it after restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'koi-tls-'))
  let store = openStore(dir)
  const servers: ReturnType<typeof createServer>[] = []
  try {
    const openssl = (...args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' })
    const read = (name: string) => readFileSync(join(dir, name), 'utf8')
    writeFileSync(
      join(dir, 'root.cnf'),
      '[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nbasicConstraints=critical,CA:TRUE\n',
    )
    writeFileSync(join(dir, 'leaf.cnf'), 'basicConstraints=critical,CA:FALSE\nsubjectAltName=IP:127.0.0.1\n')
    for (const name of ['root', 'other', 'leaf'])
      openssl(
        'req',
        '-new',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:prime256v1',
        '-nodes',
        '-subj',
        `/CN=${name}`,
        '-keyout',
        name + '.key',
        '-out',
        name + '.pem',
        ...(name === 'leaf' ? [] : ['-x509', '-days', '1', '-config', 'root.cnf']),
      )
    openssl(
      'x509',
      '-req',
      '-in',
      'leaf.pem',
      '-CA',
      'root.pem',
      '-CAkey',
      'root.key',
      '-set_serial',
      '1',
      '-days',
      '1',
      '-extfile',
      'leaf.cnf',
      '-out',
      'server.pem',
    )
    const pem = read('root.pem'),
      fingerprint = new X509Certificate(pem).fingerprint256
    const deviceId = randomUUID(),
      workspace = randomUUID(),
      ownerId = randomUUID()
    const paths: string[] = []
    async function start() {
      const server = createServer({ key: read('leaf.key'), cert: read('server.pem') }, async (req, res) => {
        paths.push(req.url!)
        if (req.url === '/redirect') {
          res.writeHead(302, { Location: '/other' })
          res.end()
          return
        }
        let body = ''
        for await (const chunk of req) body += chunk
        const step = JSON.parse(body || '{}').step
        const details = { runnerId: deviceId, ownerId, purpose: 'personal', alias: 'Synthetic' }
        res.end(
          JSON.stringify(
            step === 'review'
              ? { ...details, ownerName: 'Test', workspaceName: 'Test', pairUntil: new Date(Date.now() + 60000) }
              : { ...details, credential: randomUUID(), validUntil: new Date(Date.now() + 864000000) },
          ),
        )
      })
      servers.push(server)
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      const addr = server.address()
      if (!addr || typeof addr === 'string') throw Error()
      return `https://127.0.0.1:${addr.port}`
    }
    const baseUrl = await start(),
      other = await start()
    const vault = new Map<string, unknown>()
    const { gui } = createPairing(store, async (op, key, value) =>
      op === 'get' ? vault.get(key) : op === 'add' ? vault.set(key, value) : vault.delete(key),
    )
    const begin = () => gui({ action: 'browserStart', baseUrl })
    const save = { action: 'saveCA', baseUrl, pem, fingerprint }
    expect(await begin()).toEqual({ problem: 'untrusted' })
    for (const invalid of [read('server.pem'), read('root.key'), pem + pem])
      expect(await gui({ ...save, pem: invalid })).toEqual({ problem: 'invalidCA' })
    expect(await gui({ ...save, baseUrl: 'http://127.0.0.1' })).toEqual({ problem: 'https' })
    expect(await gui({ ...save, fingerprint: 'wrong' })).toEqual({ problem: 'changed' })
    expect(await gui({ ...save, action: 'inspectCA' })).toMatchObject({ fingerprint })
    expect(store.rootCA(baseUrl)).toBeUndefined()
    expect(await gui(save)).toMatchObject({ fingerprint })
    const wrong = read('other.pem')
    expect(await gui({ ...save, pem: wrong, fingerprint: new X509Certificate(wrong).fingerprint256 })).toEqual({
      problem: 'untrusted',
    })
    expect(paths).toEqual([])
    const { id } = (await begin()) as { id: string }
    expect(await gui({ action: 'browserReview', id, workspace, deviceId })).toMatchObject({
      ownerId,
      workspace,
      deviceId,
    })
    expect(vault.size).toBe(0)
    await gui({ action: 'browserConfirm', id, confirmed: true })
    expect(store.connections()).toHaveLength(1)
    expect(vault.size).toBe(1)
    store.close()
    store = openStore(dir)
    const transport = desktopTransport(store)
    const client = new Client({ baseUrl, workspace, version: 'v2', transport })
    await client.post('/runs/test/submit', {})
    await expect(transport(baseUrl + '/redirect', {})).rejects.toThrow('REDIRECT')
    await expect(transport(other, {})).rejects.toThrow()
    await expect(fetch(baseUrl)).rejects.toThrow()
    expect(paths).toEqual([
      `/api/v2/devices/${deviceId}/pair`,
      `/api/v2/devices/${deviceId}/pair`,
      '/api/v2/runs/test/submit',
      '/redirect',
    ])
    const restored = createPairing(store)
    expect(await restored.gui({ action: 'showCA', baseUrl })).toMatchObject({ fingerprint })
    await restored.gui({ action: 'removeCA', baseUrl, fingerprint })
    await expect(client.post('/runs/test/submit', {})).rejects.toThrow()
  } finally {
    for (const server of servers) {
      server.closeAllConnections()
      server.close()
    }
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
