import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { fixture, baseUrl } from './fixture.ts'
const f = await fixture('MCP HTTP')
const mcpPort = '4372'
const server = spawn(process.execPath, ['dist/mcp.js', '--http'], {
  env: { ...process.env, MCP_PORT: mcpPort, MCP_HOST: '127.0.0.1', API_URL: baseUrl },
  stdio: ['ignore', 'ignore', 'pipe'],
})
try {
  const [line] = await once(server.stderr, 'data', { signal: AbortSignal.timeout(6000) })
  if (!line.toString().startsWith('MCP ')) throw Error('MCP server did not start')
  const agent = await f.agent('Remote')
  const out = execFileSync(process.execPath, ['--import', 'tsx', 'apps/mcp/smoke.ts'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      API_URL: baseUrl,
      API_TOKEN: agent.token,
      WORKSPACE_ID: f.workspace.id,
      PROJECT_ID: f.project.id,
      REVIEWER_ID: f.owner.actor.id,
      MCP_URL: `http://127.0.0.1:${mcpPort}/mcp`,
    },
  })
  console.log(out.trim())
} finally {
  server.kill('SIGTERM')
}
