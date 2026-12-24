import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { runProcess } from '../apps/runner/adapters.ts'
import { sandbox } from '../apps/runner/engine-sandbox.ts'
import { liveTestPrompt } from '../packages/operations/chat.ts'

// Exercise the real macOS startup path. The endpoint never forwards requests to a model.
const binary = process.argv[2]
assert(
  process.platform === 'darwin' && binary && isAbsolute(binary),
  'Pass an absolute path to a test Codex binary on macOS',
)
const root = await realpath(await mkdtemp(join(tmpdir(), 'koi-codex-')))
const cwd = join(root, 'work'),
  home = join(root, '.codex')
let calls = 0
const server = createServer((req, res) => {
  req.resume()
  if (req.method !== 'POST' || req.url !== '/v1/responses') return res.writeHead(404).end()
  calls++
  const item = {
    type: 'message',
    id: 'msg_demo',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text: 'OK', annotations: [] }],
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  for (const event of [
    { type: 'response.created', response: { id: 'resp_demo', status: 'in_progress', output: [] } },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: 'resp_demo', status: 'completed', output: [item] } },
  ])
    res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
  res.end()
})
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  await mkdir(cwd)
  await mkdir(home)
  await writeFile(
    join(home, 'config.toml'),
    `model_provider="fixture"
model="gpt-5.4"
[model_providers.fixture]
name="Fixture"
base_url="http://127.0.0.1:${address.port}/v1"
wire_api="responses"\n`,
  )
  const command = sandbox(
    await realpath(binary),
    ['exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only', '-'],
    root,
    cwd,
    { engine: 'codex' },
  )
  command.args[1] += `(deny network-outbound)(allow network-outbound (remote tcp "localhost:${address.port}"))`
  const env = { HOME: root, CODEX_HOME: home, TMPDIR: root, PATH: '/usr/bin:/bin' }
  const result = await runProcess({ ...command, env }, cwd, liveTestPrompt, AbortSignal.timeout(20000), [], 'OK')
  assert.equal(result, 'OK')
  assert.equal(calls, 1)
  console.log('Codex macOS sandbox: one loopback request, OK. No external model.')
} finally {
  server.close()
  await rm(root, { recursive: true, force: true })
}
