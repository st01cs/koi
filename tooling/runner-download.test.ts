import { spawnSync } from 'node:child_process'
import { generateKeyPairSync, hash, sign } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, test, vi } from 'vitest'

const payload = Buffer.alloc(200001, 42)
const sha256 = hash('sha256', payload, 'hex')
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'runner-download-'))
  const cache = join(dir, 'cache')
  mkdirSync(cache, { mode: 0o700 })
  const source = join(dir, 'source')
  const manifest = join(dir, 'manifest')
  const key = join(dir, 'key')
  const signature = join(dir, 'signature')
  const pair = generateKeyPairSync('ed25519')
  const raw = JSON.stringify({ kind: 'runner-offline-update-v1', bytes: payload.length, sha256 })
  writeFileSync(key, pair.publicKey.export({ format: 'pem', type: 'spki' }))
  writeFileSync(manifest, raw)
  writeFileSync(signature, sign(null, Buffer.from(raw), pair.privateKey))
  writeFileSync(source, payload)
  const run = () =>
    spawnSync(process.execPath, ['tooling/runner-download.ts', source, manifest, signature, key, cache], {
      encoding: 'utf8',
    })
  return { signature, pair, dir, cache, source, manifest, key, run, ready: join(cache, `${sha256}.dmg`) }
}
let f: ReturnType<typeof fixture>
afterEach(() => rmSync(f.dir, { recursive: true, force: true }))

test('I11 resumes across processes, verifies again on cache hit and rejects subsequent damage', () => {
  f = fixture()
  writeFileSync(f.source, payload.subarray(0, 77777))
  expect(f.run().status).toBe(1)
  expect(readFileSync(`${f.ready}.part`)).toEqual(payload.subarray(0, 77777))
  expect(readdirSync(f.cache).filter((name) => name !== '.download.sqlite')).toEqual([`${sha256}.dmg.part`])
  writeFileSync(f.source, payload)
  expect(JSON.parse(f.run().stdout)).toEqual({ ready: f.ready, resumedAt: 77777 })
  expect(readFileSync(f.ready).equals(payload)).toBe(true)
  rmSync(f.source)
  expect(f.run().status).toBe(0)
  writeFileSync(f.ready, Buffer.alloc(payload.length))
  expect(f.run().status).toBe(1)
})

test('I12 discards damaged partial data and retries from scratch', () => {
  f = fixture()
  writeFileSync(`${f.ready}.part`, 'bad')
  expect(f.run().status).toBe(1)
  expect(readdirSync(f.cache).filter((name) => name !== '.download.sqlite')).toEqual([])
  expect(JSON.parse(f.run().stdout).resumedAt).toBe(0)
})

test.each(['publisher', 'manifest', 'oversize', 'digest', 'link'])('I12 rejects %s without publishing', (reason) => {
  f = fixture()
  if (reason === 'publisher')
    writeFileSync(f.key, generateKeyPairSync('ed25519').publicKey.export({ format: 'pem', type: 'spki' }))
  if (reason === 'manifest') writeFileSync(f.manifest, `${readFileSync(f.manifest)} `)
  if (reason === 'oversize') writeFileSync(f.source, Buffer.alloc(payload.length + 1))
  if (reason === 'digest') writeFileSync(f.source, Buffer.alloc(payload.length))
  if (reason === 'link') symlinkSync(f.source, `${f.ready}.part`)
  expect(f.run().status).toBe(1)
  expect(readdirSync(f.cache).filter((name) => name !== '.download.sqlite')).toEqual(
    reason === 'link' ? [`${sha256}.dmg.part`] : [],
  )
})

test('parallel acquisition cannot touch another writer’s partial package', () => {
  f = fixture()
  const db = new DatabaseSync(join(f.cache, '.download.sqlite'))
  try {
    db.exec('BEGIN EXCLUSIVE')
    writeFileSync(`${f.ready}.part`, payload.subarray(0, 777))
    expect(f.run().stderr).toContain('Cache busy')
    expect(readFileSync(`${f.ready}.part`)).toEqual(payload.subarray(0, 777))
  } finally {
    db.close()
  }
  expect(JSON.parse(f.run().stdout).resumedAt).toBe(777)
})

const url = 'https://updates.invalid/Runner.dmg'
function signedRemote(source = url) {
  f = fixture()
  const raw = Buffer.from(
    JSON.stringify({ kind: 'runner-https-update-v1', bytes: payload.length, sha256, url: source, etag: '"release"' }),
  )
  writeFileSync(f.manifest, raw)
  writeFileSync(f.signature, sign(null, raw, f.pair.privateKey))
  return async (address = source) =>
    (await import('./runner-download.ts')).acquire(address, f.manifest, f.signature, f.key, f.cache)
}
afterEach(() => vi.unstubAllGlobals())

test('I11 resumes only the signed HTTPS object after a truncated response', async () => {
  const run = signedRemote()
  const headers = { etag: '"release"', 'content-length': String(payload.length) }
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response(payload.subarray(0, 777), { headers }))
    .mockResolvedValueOnce(
      new Response(payload.subarray(777), {
        status: 206,
        headers: {
          ...headers,
          'content-length': String(payload.length - 777),
          'content-range': `bytes 777-200000/200001`,
        },
      }),
    )
  vi.stubGlobal('fetch', request)
  await expect(run()).rejects.toThrow('Incomplete')
  expect(await run()).toEqual({ ready: f.ready, resumedAt: 777 })
  expect(request).toHaveBeenLastCalledWith(
    url,
    expect.objectContaining({
      redirect: 'error',
      credentials: 'omit',
      headers: expect.objectContaining({ Range: 'bytes=777-', 'If-Match': '"release"' }),
    }),
  )
  expect(readFileSync(f.ready).equals(payload)).toBe(true)
})

test.each(['etag', 'range', 'encoding', 'ignored', 'redirect'])(
  'I12 preserves partial file on invalid %s',
  async (reason) => {
    const run = signedRemote()
    writeFileSync(`${f.ready}.part`, payload.subarray(0, 777))
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(payload.subarray(777), {
          status: reason === 'ignored' ? 200 : reason === 'redirect' ? 302 : 206,
          headers: {
            etag: reason === 'etag' ? '"other"' : '"release"',
            'content-length': String(payload.length - 777),
            'content-range': reason === 'range' ? 'bytes 0-200000/200001' : 'bytes 777-200000/200001',
            'content-encoding': reason === 'encoding' ? 'gzip' : 'identity',
          },
        }),
      ),
    )
    await expect(run()).rejects.toThrow('Unexpected')
    expect(readFileSync(`${f.ready}.part`).equals(payload.subarray(0, 777))).toBe(true)
  },
)

test.each(['http://updates.invalid/a', 'https://user@updates.invalid/a', url])(
  'rejects insecure or substituted source %s before network',
  async (source) => {
    const run = signedRemote(source)
    const request = vi.fn()
    vi.stubGlobal('fetch', request)
    await expect(run(source === url ? `${url}.other` : source)).rejects.toThrow('approved HTTPS')
    expect(request).not.toHaveBeenCalled()
  },
)
