// D0 only: synthetic workload; no platform, account, directory or command parameters.
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
const socket = process.argv[2]
if (!socket) throw Error('missing D0 socket')
process.umask(0o077)
let seq = 0
const lines: string[] = []
const server = createServer((client) => {
  client.setTimeout(1500, () => client.destroy())
  client.on('error', () => client.destroy())
  let input = ''
  client.setEncoding('utf8').on('data', (chunk) => {
    input += chunk
    if (input.length > 512) return client.destroy()
    if (!input.includes('\n')) return
    client.removeAllListeners('data')
    client.setTimeout(0)
    try {
      const { version, method } = JSON.parse(input)
      if (version !== 1 || method !== 'status') return client.end('{"error":"unsupported"}\n')
      client.write(`${JSON.stringify({ version, seq, pid: process.pid, tail: lines.slice(-10) })}\n`)
      const timer = setInterval(() => {
        if (!client.writableNeedDrain) client.write(`${JSON.stringify({ seq, line: lines.at(-1) })}\n`)
      }, 100)
      client.once('close', () => clearInterval(timer))
    } catch {
      client.destroy()
    }
  })
})
server.listen(socket, () => {
  if (process.argv[3] === 'idle') return
  const child = spawn(
    process.execPath,
    ['-e', `let n=0;setInterval(()=>{process.stdout.write('sample '+ ++n+'\\n')},1)`],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  )
  let rest = ''
  child.stdout.setEncoding('utf8').on('data', (data) => {
    const batch = (rest + data).split('\n')
    rest = batch.pop()!
    seq += batch.length
    lines.push(...batch)
    if (lines.length > 100) lines.splice(0, lines.length - 100)
  })
  process.once('SIGTERM', () => {
    child.kill()
    server.close()
    process.exit(0)
  })
})
