import { fileURLToPath } from 'node:url'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { product } from '../../packages/sdk/index.ts'

export async function connect(env: NodeJS.ProcessEnv, url?: string, extended = false) {
  const client = new Client({ name: `${product.name} smoke`, version: '1.0.0' })
  const transport = url
    ? new StreamableHTTPClientTransport(new URL(url), {
        requestInit: {
          headers: {
            Authorization: `Bearer ${env.API_TOKEN}`,
            'X-Workspace-Id': env.WORKSPACE_ID ?? '',
            ...(env.KOI_API_VERSION ? { 'X-Koi-Api-Version': env.KOI_API_VERSION } : {}),
          },
          redirect: 'error',
        },
      })
    : new StdioClientTransport({
        command: process.execPath,
        args: [
          '--import',
          import.meta.resolve('tsx'),
          fileURLToPath(new URL('./index.ts', import.meta.url)),
          ...(extended ? ['--extended'] : []),
        ],
        env: Object.fromEntries(
          ['API_URL', 'API_TOKEN', 'WORKSPACE_ID', 'CLI_HOME', 'KOI_API_VERSION']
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
