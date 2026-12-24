// macOS development only. No system trust changes, launch agents or PID-based kills.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { get } from 'node:https'
import { connect, createServer, isIPv4 } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseEnv } from 'node:util'

process.umask(0o077)
const dir = '.local/lan'
const socket = `${dir}/control.sock`
const data = join(homedir(), '.koi-test-https')
const root = join(data, 'caddy/pki/authorities/local/root.crt')
const caddyEnv = { HOME: homedir(), PATH: process.env.PATH, XDG_DATA_HOME: data, XDG_CONFIG_HOME: data }
const node = existsSync('.local/tools/node_modules/.bin/node')
  ? '.local/tools/node_modules/.bin/node'
  : process.execPath
const command = process.argv[2]

async function privateDir(path) {
  await mkdir(path, { recursive: true, mode: 0o700 })
  const info = await lstat(path)
  if (!info.isDirectory() || info.uid !== process.getuid() || info.mode & 0o077)
    throw Error(`Expected private directory (0700): ${path}`)
}
function wifi() {
  const ports = execFileSync('/usr/sbin/networksetup', ['-listallhardwareports'], { encoding: 'utf8' })
  const device = /Hardware Port: Wi-Fi\s+Device: (en\d+)/.exec(ports)?.[1]
  if (!device) throw Error('Cannot identify the macOS Wi-Fi interface.')
  const ip = execFileSync('/usr/sbin/ipconfig', ['getifaddr', device], { encoding: 'utf8' }).trim()
  if (!isIPv4(ip) || ip === '0.0.0.0' || ip.startsWith('127.')) throw Error('Wi-Fi needs an IPv4 address.')
  return { ip, device, url: `https://${ip}:8443` }
}
async function certificate(exportPublic = false) {
  if (!existsSync(root)) throw Error('Missing local CA. Run pnpm lan:setup first.')
  const cert = new X509Certificate(await readFile(root))
  if (!cert.ca || cert.validToDate <= new Date()) throw Error('Invalid local CA.')
  console.log(`CA SHA-256: ${cert.fingerprint256}`)
  if (exportPublic) {
    const path = `${dir}/koi-test-ca.crt`
    const tmp = `${path}.${process.pid}`
    await writeFile(tmp, cert.toString(), { flag: 'wx' })
    await rename(tmp, path)
    console.log(`Public certificate: ${path}`)
  }
  return cert.toString()
}
async function setup({ ip, url, device }) {
  await privateDir(data)
  const config = `{
\tadmin off
\tpersist_config off
\tauto_https disable_redirects
\tdefault_sni ${ip}
\tskip_install_trust
\tgrace_period 5s
}

${url} {
\tbind ${ip}
\ttls internal
\treverse_proxy 127.0.0.1:4310
}
`
  console.log(`Wi-Fi ${device}: ${url}`)
  execFileSync('caddy', ['validate', '--config', '-', '--adapter', 'caddyfile'], {
    input: config,
    env: caddyEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const ca = await certificate(true)
  return { config, ca }
}
async function health(url, ca) {
  return new Promise((resolve, reject) => {
    const req = get(
      `${url}/api/v1/health`,
      { ca, headers: { Origin: url }, signal: AbortSignal.timeout(2500) },
      (res) => {
        let body = ''
        res.on('data', (chunk) => {
          body += chunk
        })
        res.on('error', reject)
        res.on('end', () => {
          if (res.statusCode !== 200 || !/"status"\s*:\s*"ok"/.test(body))
            return reject(Error(`Health HTTP ${res.statusCode}`))
          resolve()
        })
      },
    )
    req.on('error', reject)
  })
}
// Only the owner can reach this Unix socket. Never signal unrelated servers on these ports.
async function control(action) {
  const client = connect(socket)
  client.setTimeout(30000, () => client.destroy(Error('Control timeout')))
  try {
    await once(client, 'connect')
    client.write(`${action}\n`)
    let body = ''
    for await (const part of client) body += part
    return JSON.parse(body)
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ECONNREFUSED') return null
    throw error
  } finally {
    client.destroy()
  }
}
async function localDatabase() {
  const url = process.env.DATABASE_URL || parseEnv(await readFile('.env', 'utf8')).DATABASE_URL
  if (!url || !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname))
    throw Error('LAN mode requires a local test database.')
  // Only restart the existing embedded dev cluster from local.sh. Never migrate, seed or reset it.
  const ctl = '.local/tools/node_modules/@embedded-postgres/darwin-arm64/native/bin/pg_ctl'
  if (new URL(url).host !== '127.0.0.1:55432' || !existsSync(ctl) || !existsSync('.local/pgdata/PG_VERSION')) return
  const args = ['-D', join(process.cwd(), '.local/pgdata')]
  if (spawnSync(ctl, [...args, 'status'], { stdio: 'ignore' }).status === 3) {
    execFileSync(ctl, [...args, '-l', join(process.cwd(), '.local/pg.log'), '-o', '-p 55432 -h 127.0.0.1', 'start'])
  }
}
async function start(target) {
  const { ip, url } = target
  const { config, ca } = await setup(target)
  for (const path of ['dist/api.js', 'dist/worker.js', 'apps/web/dist/index.html']) {
    if (!existsSync(path)) throw Error('Missing build. Run pnpm build first.')
  }
  for (const [host, port] of [
    ['127.0.0.1', 4310],
    [ip, 4310],
    [ip, 8443],
  ]) {
    const probe = createServer()
    probe.listen(port, host)
    await once(probe, 'listening')
    probe.close()
  }
  await localDatabase()
  const env = { ...process.env, HOST: '127.0.0.1', PORT: '4310', APP_URL: url }
  const children = []
  let stopping = false,
    ready = false,
    workerReady = false
  const server = createServer((client) => {
    client.setTimeout(35000, () => client.destroy())
    client.on('error', () => client.destroy())
    client.once('data', async (data) => {
      if (data.toString().trim() === 'stop') await shutdown()
      client.end(JSON.stringify({ url, ready, stopping, workerReady }))
    })
  })
  async function shutdown() {
    if (stopping) return
    stopping = true
    ready = false
    const closed = children
      .filter((c) => c.pid && c.exitCode === null && !c.signalCode)
      .map((child) => {
        const done = once(child, 'close')
        child.kill('SIGTERM')
        return done
      })
    await Promise.allSettled(closed)
    server.close()
  }
  function launch(file, args, options) {
    const child = spawn(file, args, options)
    children.push(child)
    const failed = () => {
      if (stopping) return
      console.error(`Unexpected exit: ${file} ${args[0]}`)
      process.exitCode = 1
      void shutdown()
    }
    child.once('error', failed)
    child.once('exit', failed)
    return child
  }
  server.listen(socket)
  await once(server, 'listening')
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => void shutdown())
  try {
    launch(node, ['dist/api.js'], { env, stdio: 'inherit' })
    const worker = launch(node, ['dist/worker.js'], { env, stdio: ['ignore', 'pipe', 'inherit'] })
    worker.stdout.on('data', (chunk) => {
      if (chunk.toString().includes('worker ready')) workerReady = true
      process.stdout.write(chunk)
    })
    const proxy = launch('caddy', ['run', '--config', '-', '--adapter', 'caddyfile'], {
      env: caddyEnv,
      stdio: ['pipe', 'inherit', 'inherit'],
    })
    proxy.stdin.on('error', () => {})
    proxy.stdin.end(config)
    for (let i = 0; i < 80 && !stopping; i++) {
      await delay(250)
      if (!workerReady) continue
      try {
        await health(url, ca)
      } catch (error) {
        if (i === 79) throw error
        continue
      }
      if (stopping) return
      ready = true
      console.log(`koi ready: ${url} (Ctrl+C or pnpm lan:stop)`)
      return
    }
    if (!stopping) throw Error('Worker or HTTPS not ready.')
  } catch (error) {
    await shutdown()
    throw error
  }
}
async function main() {
  await privateDir(dir)
  if (command === 'cert') return certificate(true)
  if (command === 'setup') return setup(wifi())
  const state = await control(command === 'stop' ? 'stop' : 'status')
  if (command === 'stop') return console.log(state ? 'koi LAN stopped.' : 'koi LAN already stopped.')
  if (command === 'status' || state) {
    if (!state) throw Error('koi LAN stopped.')
    console.log(`${state.url} · Worker ${state.workerReady ? 'ready' : 'starting'}`)
    if (state.stopping || !state.ready) throw Error('koi LAN not ready.')
    if (wifi().url !== state.url) throw Error('Wi-Fi changed. Run pnpm lan:stop then pnpm lan:start.')
    await health(state.url, await certificate())
    return console.log('HTTPS + API + database OK')
  }
  if (command !== 'start') throw Error('Expected setup, start, status, cert or stop.')
  if (existsSync(socket) && (await lstat(socket)).isSocket()) await rm(socket)
  await start(wifi())
}
main().catch((error) => {
  console.error(
    error.code === 'EADDRINUSE' ? 'Already running or port in use. Stop the old instance first.' : error.message,
  )
  process.exitCode = 1
})
