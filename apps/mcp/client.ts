import { fileURLToPath } from 'node:url'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { product } from '../../packages/sdk/index.ts'

export async function connect(env: NodeJS.ProcessEnv, url?: string) {
  const client = new Client({ name: `${product.name} smoke`, version: '1.0.0' })
  const transport = url
    ? new StreamableHTTPClientTransport(new URL(url), {
        requestInit: {
          headers: { Authorization: `Bearer ${env.API_TOKEN}`, 'X-Workspace-Id': env.WORKSPACE_ID ?? '' },
          redirect: 'error',
        },
      })
    : new StdioClientTransport({
        command: process.execPath,
        args: ['--import', import.meta.resolve('tsx'), fileURLToPath(new URL('./index.ts', import.meta.url))],
        env: Object.fromEntries(
          ['API_URL', 'API_TOKEN', 'WORKSPACE_ID', 'CLI_HOME']
            .map((key) => [key, env[key] ?? ''])
            .filter((pair) => pair[1]),
        ),
      })
  try {
    await client.connect(transport)
    return client
  } catch (e) {
    await client.close()
    throw e
  }
}
