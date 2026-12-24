import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import type { Bot, Client, Issue, Page, Pending, Project, RecordItem, Me } from '../packages/sdk/index.ts'
import { remote } from '../apps/mcp/server.ts'
import { connect } from '../apps/mcp/client.ts'
export async function verify(admin: Client, bot: Bot, self: Client, project: Project) {
  const assigned = await admin.post<Issue>('/issues', {
    projectId: project.id,
    title: '待办跨入口验证',
    assigneeId: bot.id,
  })
  const path = `/issues/${assigned.id}`
  const pending = async (client: Client, id: string) =>
    (await client.get<Page<Pending>>('/pending')).items.find((p) => p.id === id)
  assert.equal((await pending(self, assigned.id))?.kind, 'assignment')
  assert(!(await pending(admin, assigned.id)))
  await self.post(path + '/accept', {})
  assert(!(await pending(self, assigned.id)))
  const human = (await admin.get<Me>('/me')).actor
  const ask = await self.post<RecordItem>(path + '/decisions', { question: 'Approve release notes?', toId: human.id })
  const expected = await pending(admin, ask.id)
  assert.equal(expected?.kind, 'decision')
  const env = {
    ...process.env,
    API_URL: admin.baseUrl,
    WORKSPACE_ID: admin.workspace,
    API_TOKEN: admin.token,
    KOI_API_VERSION: 'v2',
  }
  const cli = JSON.parse(
    execFileSync(process.execPath, ['dist/cli.js', 'pending', '--json'], { encoding: 'utf8', env }),
  ) as Page<Pending>
  assert.deepEqual(
    cli.items.find((p) => p.id === ask.id),
    expected,
  )
  const mcp = await connect(env)
  try {
    const result = await mcp.callTool({ name: 'pending', arguments: {} })
    assert.deepEqual(
      (result.structuredContent as Page<Pending>).items.find((p) => p.id === ask.id),
      expected,
    )
    const adapter = remote(admin.baseUrl, false, 'v2')
    try {
      const url = (await adapter.listen({ host: '127.0.0.1', port: 0 })) + '/mcp'
      const http = await connect(env, url)
      try {
        const result = await http.callTool({ name: 'pending', arguments: {} })
        assert.deepEqual(
          (result.structuredContent as Page<Pending>).items.find((p) => p.id === ask.id),
          expected,
        )
        const denied = await fetch(url, {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + admin.token,
            'X-Workspace-Id': admin.workspace!,
            'X-Koi-Api-Version': 'v1',
            'Content-Type': 'application/json',
          },
          body: '{}',
        })
        assert.equal(denied.status, 409)
      } finally {
        await http.close()
      }
    } finally {
      await adapter.close()
    }
    await admin.post(expected!.source, { answer: 'Approved' })
    await assert.rejects(admin.post(expected!.source, { answer: 'Approved' }), { code: 'ALREADY_RESOLVED' })
    assert(!(await pending(admin, ask.id)))
  } finally {
    await mcp.close()
  }
  console.log(
    JSON.stringify({
      slice: 'B8',
      decision: ask.id,
      entries: ['REST', 'CLI', 'MCP stdio', 'MCP HTTP'],
      duplicate: 'ALREADY_RESOLVED',
    }),
  )
}
