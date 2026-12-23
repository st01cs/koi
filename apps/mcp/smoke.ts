import { workflow } from '../cli/workflow.ts'
import { connect } from './client.ts'
const client = await connect(process.env, process.env.MCP_URL)
try {
  await client.listTools()
  await workflow(process.argv.includes('--mixed') ? 'mixed' : 'mcp', async (name, params) => {
    const result = await client.callTool({ name, arguments: params })
    if (result.isError) throw new Error(`${name}: ${JSON.stringify(result.structuredContent ?? result.content)}`)
    return result.structuredContent
  })
} finally {
  await client.close()
}
