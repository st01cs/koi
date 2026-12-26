import { execFile } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { sandbox } from '../apps/runner/engine-sandbox.ts'

const exec = promisify(execFile)
const root = await realpath(await mkdtemp(join(tmpdir(), 'koi-sd-')))
const server = createServer((_, response) => response.end('synthetic-stable'))
try {
  const state = await mkdtemp(join(root, 'state-'))
  const cwd = await mkdtemp(join(root, 'checkout-'))
  const outside = join(root, 'unrelated')
  await writeFile(outside, 'unchanged')
  await new Promise<void>((ready, reject) => {
    server.once('error', reject).listen(0, '127.0.0.1', ready)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('NO_LISTENER')
  const url = 'http://127.0.0.1:' + address.port
  const binary = '/usr/bin/curl'
  const args = ['-q', '--noproxy', '*', '--max-time', '3', '--silent', '--fail', url]
  const options = { cwd, env: { PATH: '/usr/bin:/bin' }, timeout: 5000 }
  const control = async () => {
    if ((await exec(binary, args, options)).stdout !== 'synthetic-stable') throw Error('CONTROL_FAILED')
  }
  await control()
  const check = sandbox(
    '/bin/sh',
    ['-c', 'echo ok > inside && ! cat ../unrelated && ! (echo fail > ../unrelated)'],
    state,
    cwd,
  )
  await exec(check.binary, check.args, options)
  if ((await readFile(join(cwd, 'inside'), 'utf8')) !== 'ok\n' || (await readFile(outside, 'utf8')) !== 'unchanged')
    throw Error('FILESYSTEM_CHECK_FAILED')
  const probe = sandbox(binary, args, state, cwd)
  const result = await exec(probe.binary, probe.args, options).then(
    ({ stdout }) => (stdout === 'synthetic-stable' ? 'reachable' : 'unknown'),
    (err) => (err.code === 7 ? 'connect-failed' : 'unknown'),
  )
  await control()
  console.log(
    JSON.stringify({
      check: 'AC-SD-01',
      platform: process.platform,
      checkoutWrite: true,
      siblingReadWrite: false,
      loopback: result,
    }),
  )
  if (result !== 'connect-failed') process.exitCode = 1
} finally {
  server.close()
  await rm(root, { recursive: true, force: true })
}
