import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { defaultUrl, origin, settings } from '../cli/config.ts'
import { remote, tools } from './server.ts'
const extended = process.argv.includes('--extended')
if (process.argv.includes('--http')) {
  const app = remote(origin(process.env.API_URL ?? defaultUrl), extended)
  const url = await app.listen({
    host: process.env.MCP_HOST ?? '127.0.0.1',
    port: Number(process.env.MCP_PORT ?? 4312),
  })
  console.error(`MCP ${url}/mcp`)
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void app.close())
} else {
  const { client } = settings()
  serveStdio(() => tools(client, extended))
}
