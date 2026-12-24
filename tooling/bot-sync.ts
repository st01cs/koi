import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, symlinkSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect } from '../apps/mcp/client.ts'
import type { Bot, Client } from '../packages/sdk/index.ts'
import type { Home } from '../packages/operations/home.ts'

export async function sync(admin: Client, bot: Bot) {
  const folder = mkdtempSync(join(tmpdir(), 'koi-home-'))
  const env = {
    ...process.env,
    API_URL: admin.baseUrl,
    API_TOKEN: admin.token,
    WORKSPACE_ID: admin.workspace,
    KOI_API_VERSION: 'v2',
  }
  const args = (action: string) => ['dist/cli.js', 'home', action, bot.id, '--dir', folder, '--json']
  const cli = (action: string) => JSON.parse(execFileSync(process.execPath, args(action), { env, encoding: 'utf8' }))
  const mcp = await connect(env, undefined, true)
  try {
    cli('pull')
    const first = join(folder, 'SOUL.md')
    const changed = readFileSync(first, 'utf8') + '\n## CLI edit\nUse a separate worktree.\n'
    writeFileSync(first, changed)
    assert.equal(cli('status').items.filter((f: { dirty: boolean }) => f.dirty).length, 1)
    assert.equal(cli('diff').items.length, 1)
    const proposal = cli('push')
    assert.equal(proposal.status, 'pending')
    const path = `/bots/${bot.id}/home`
    await admin.post(path + '/review', { proposalId: proposal.proposalId, decision: 'approve' })
    const data = await mcp.callTool({ name: 'home_pull', arguments: { botId: bot.id } })
    assert.equal((data.structuredContent as Home).items.find((f) => f.path === 'SOUL.md')?.content, changed)
    cli('pull')
    unlinkSync(first)
    symlinkSync(join(folder, 'AGENTS.md'), first)
    const rejected = spawnSync(process.execPath, args('push'), { env, encoding: 'utf8' })
    assert.equal(rejected.status, 2)
    console.log('B2: private directory sync, blocked symlink and MCP readback')
  } finally {
    await mcp.close()
    rmSync(folder, { recursive: true, force: true })
  }
}
