import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { once } from 'node:events'
import { spawn, execFileSync } from 'node:child_process'
import { Client as Postgres } from 'pg'
import { Client, type Bot, type Issue } from '../packages/sdk/index.ts'
import type { Home } from '../packages/operations/home.ts'
import { setup } from './bot-flow.ts'
import { baseUrl } from './fixture.ts'

const slot = 'bot-recovery.json'
const mode = process.argv[2]
assert.equal(new URL(baseUrl).hostname, '127.0.0.1')
if (mode === 'snapshot') {
  const source = new URL(process.env.KOI_TEST_ADMIN_URL!)
  assert.equal(source.hostname, '127.0.0.1')
  assert(source.port && source.port !== '5432' && source.port === process.env.PGPORT && source.pathname === '/postgres')
  const { admin, project, workspace } = await setup()
  const bot = await admin.post<Bot>('/bots', { name: 'Atlas', username: 'atlas', state: 'active' })
  const issue = await admin.post<Issue>('/issues', { projectId: project.id, title: '恢复演练', assigneeId: bot.id })
  const payload = Buffer.from('koi recovery · 合成附件')
  const attachment = await admin.post<{ id: string }>('/files', {
    issueId: issue.id,
    name: 'sample.txt',
    content: payload.toString('base64'),
  })
  const device = await admin.post<{ id: string; pairCode: string }>('/devices', {
    name: 'Recovery station',
    purpose: 'temporary',
  })
  // Empty bindings: the built device process can only pair and announce, not run an engine.
  const config = 'idle.json'
  writeFileSync(
    config,
    JSON.stringify({
      version: 'v2',
      baseUrl,
      workspace: workspace.id,
      deviceId: device.id,
      pairCode: device.pairCode,
      tools: [],
      bindings: [],
    }),
    { flag: 'wx', mode: 0o600 },
  )
  const child = spawn(process.execPath, ['dist/runner.js'], {
    env: { PATH: process.env.PATH, RUNNER_CONFIG: config },
    stdio: 'ignore',
  })
  const closed = once(child, 'close')
  try {
    for (let i = 0; i < 60; i++) {
      const { items } = await admin.get<{ items: { paired: boolean; report: { accepting: boolean } | null }[] }>(
        '/devices',
      )
      if (items[0]?.paired && items[0].report?.accepting === false) break
      assert(i < 59 && child.exitCode === null, 'Idle Runner did not pair')
      await delay(120)
    }
  } finally {
    child.kill('SIGTERM')
    await closed
    unlinkSync(config)
  }
  const root = `/bots/${bot.id}/memory`
  const add = (content: string) =>
    admin.post<{ id: string; version: number }>(root, {
      projectId: project.id,
      content,
      kind: 'fact',
      visibility: 'bot',
    })
  const keep = await add('synthetic retained fact')
  const erase = await add('synthetic fact removed after snapshot')
  const target = new URL(source)
  const name = 'recovery_' + randomUUID().replaceAll('-', '')
  target.pathname = '/' + name
  const backup = (action: string) =>
    execFileSync(process.execPath, ['dist/backup.js', action, 'snapshot'], {
      env: {
        ...process.env,
        ADMIN_DATABASE_URL: source.href,
        RESTORE_DATABASE_URL: target.href,
        RESTORE_FILE_ROOT: 'restored-files',
      },
      stdio: 'inherit',
    })
  backup('backup')
  await admin.patch('/devices/' + device.id, { action: 'revoke' })
  await admin.patch(root + '/' + erase.id, { projectId: project.id, version: erase.version, action: 'erase' })
  const cluster = new Postgres({ connectionString: source.href })
  await cluster.connect()
  try {
    await cluster.query(`create database ${name}`)
    try {
      backup('restore')
      const restored = new Postgres({ connectionString: target.href })
      await restored.connect()
      try {
        const file = (
          await restored.query('select object_id from files where workspace_id=$1 and record_id=$2', [
            workspace.id,
            attachment.id,
          ])
        ).rows[0]
        assert.deepEqual(readFileSync(`restored-files/${workspace.id}/${file.object_id}`), payload)
        assert.equal((await restored.query('select from credentials')).rowCount, 0)
        assert.equal(
          (
            await restored.query(
              'select from routing_devices where id=$1 and revoked and credential_digest is null and pair_digest is null',
              [device.id],
            )
          ).rowCount,
          1,
        )
        for (const table of ['bot_memories', 'bot_memory_history']) {
          const rows = await restored.query(`select id from ${table} where bot_id=$1`, [bot.id])
          assert.deepEqual(rows.rows, [{ id: keep.id }])
        }
        assert.equal(
          (await restored.query('select from bot_memory_erasures where bot_id=$1 and id=$2', [bot.id, erase.id]))
            .rowCount,
          1,
        )
        assert.equal(
          (await restored.query('select from issues where id=$1 and assignee_id=$2', [issue.id, bot.id])).rowCount,
          1,
        )
      } finally {
        await restored.end()
      }
    } finally {
      await cluster.query(`drop database ${name}`)
    }
  } finally {
    await cluster.end()
  }
  const home = await admin.get<Home>(`/bots/${bot.id}/home`)
  writeFileSync(slot, JSON.stringify({ token: admin.token, workspace: workspace.id, bot, issue, home }), {
    flag: 'wx',
    mode: 0o600,
  })
  console.log(
    JSON.stringify({
      slice: 'B9',
      snapshot: true,
      restored: true,
      attachmentBytes: payload.length,
      devicePaired: true,
      credentialsReset: true,
      retained: 1,
      erased: 1,
    }),
  )
} else if (mode === 'restart') {
  const { token, workspace, bot, issue, home } = JSON.parse(readFileSync(slot, 'utf8'))
  unlinkSync(slot)
  const client = new Client({ baseUrl, token, workspace, version: 'v2' })
  assert.deepEqual(await client.get('/bots/' + bot.id), bot)
  assert.deepEqual(await client.get(`/bots/${bot.id}/home`), home)
  assert.deepEqual(await client.get('/issues/' + issue.id), issue)
  console.log(
    JSON.stringify({
      slice: 'B9',
      restart: true,
      workspace,
      botId: bot.id,
      issueId: issue.id,
      homeFiles: home.items.length,
    }),
  )
} else throw Error('Expected snapshot or restart')
