import * as jira from './jira.ts'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { describe, expect, it, vi } from 'vitest'
import { context, download, type Register } from '../../apps/api/core.ts'
import { register, tick } from './index.ts'
import { attachment, baseUrl, publicAddress, reader, seal, search, type Reader } from './jira.ts'
import { csvTickets, mapping, ImportError } from './model.ts'

const options = { url: 'https://jira.example.test', mapping: mapping.parse({}), statuses: ['To Do', 'Done'] }
const csv = `Issue key,Issue id,Summary,Parent id,Comment,Comment,Created,Updated,Assignee,Attachment,Inward issue link (Blocks),Sprint,Fix Version/s
ABC-12,2,"Sub, task",1,1/Jun/24 3:10 PM;bot;hi,2/Jun/24 3:10 PM;bot;there,1/Jun/24 3:10 PM,2024-06-02T10:00:00Z,bot,link only,ABC-14,S1,v1
ABC-10,1,Parent,,,,,,,,,,
ABC-14,3,Blocker,,,,,,,,,,`
it.each(['cloud', 'dc'] as const)('reads %s CSV repeated columns and dates', async () => {
  const rows = await Array.fromAsync(csvTickets(csv, options))
  expect(rows[0]).toMatchObject({
    title: 'Sub, task',
    parent: '1',
    blockedBy: ['ABC-14'],
    created: '2024-06-01T15:10:00.000Z',
    files: [],
    assignee: { id: 'bot', actorId: null },
  })
  expect(rows[0]?.records.map((r) => r.kind)).toEqual(['comment', 'comment', 'sprint', 'release'])
  expect(rows[0]?.warnings.join(',')).toContain('reference only')
  await expect(Array.fromAsync(csvTickets('a,b\n"oops', options))).rejects.toThrow('Malformed CSV')
})
it.each(['cloud', 'dc'] as const)('paginates %s API and reads binary attachment', async (source) => {
  const read: Reader = async (path, file) => {
    if (file) {
      expect(path).toContain(source === 'dc' ? '/secure/attachment/7/' : '/attachment/content/7')
      return Buffer.from([255, 0, 12])
    }
    if (path.includes('/comment?')) return Buffer.from(JSON.stringify({ comments: [{ body: 'one' }, { body: 'two' }] }))
    expect(path).toContain(source === 'dc' ? '/2/search?' : '/3/search/jql?')
    return Buffer.from(
      JSON.stringify({
        total: 2,
        nextPageToken: 'next',
        issues: [
          {
            id: '4',
            key: 'ABC-1',
            changelog: { histories: [{ items: [{ field: 'status', toString: 'Closed' }] }] },
            fields: {
              summary: 'Example',
              description: { type: 'doc', content: [{ type: 'paragraph', content: [{ text: 'hello' }] }] },
              comment: { comments: [], total: 2 },
              worklog: { worklogs: [{ id: '5', timeSpentSeconds: 90 }] },
              attachment: [{ id: '7', filename: 'a.txt', size: 3, content: 'https://localhost/bad' }],
            },
          },
        ],
      }),
    )
  }
  const page = await search(read, source, 'ABC', null, options)
  expect(page.next).toBe(source === 'dc' ? '1' : 'next')
  const t = page.tickets[0]!
  expect(t.description).toBe('hello')
  expect(t.records.map((r) => r.kind)).toEqual(['comment', 'comment', 'history', 'worklog'])
  expect(await attachment(read, source, t.files[0]!)).toEqual(Buffer.from([255, 0, 12]))
})
it('rejects private addresses, URL credentials and credential reuse in another scope', () => {
  for (const u of [
    'http://example.test',
    'https://127.1',
    'https://[::1]',
    'https://169.254.169.254',
    'https://user@example.test',
    'https://localhost',
    'https://2130706433',
    'https://internal.local',
    'https://a.test?q=token',
  ])
    expect(() => baseUrl(u)).toThrow()
  for (const ip of ['10.0.0.1', '192.168.10.1', '100.64.0.1', '172.31.0.1', '0.0.0.0', '::ffff:127.0.0.1'])
    expect(publicAddress(ip)).toBe(false)
  const before = process.env.IMPORT_SECRET
  try {
    process.env.IMPORT_SECRET = randomUUID()
    const token = randomUUID(),
      encrypted = seal('one', token)
    expect(encrypted).not.toContain(token)
    expect(() => reader(options.url, 'two', encrypted)).toThrow()
  } finally {
    if (before) process.env.IMPORT_SECRET = before
    else delete process.env.IMPORT_SECRET
  }
})

describe.skipIf(!process.env.MIGRATION_TEST_DATABASE_URL)('PostgreSQL RLS, using isolated test tenant', () => {
  it.each(['cloud', 'dc'])(
    'previews %s, pauses, restores links, skips replay and preserves local edits',
    async (source) => {
      const pool = new Pool({ connectionString: process.env.MIGRATION_TEST_DATABASE_URL }),
        db = await pool.connect()
      try {
        await db.query('begin')
        const ws = randomUUID(),
          actor = randomUUID(),
          project = randomUUID()
        await db.query(`insert into spaces(id,name) values($1,'Import test')`, [ws])
        await db.query(`select set_config('app.workspace_id',$1,true),set_config('app.actor_id',$2,true)`, [ws, actor])
        await db.query(`insert into members(actor_id,name,role,type) values ($1,'Test','admin','human')`, [actor])
        await db.query(
          `insert into projects(id,key,name,statuses,transitions) values ($1,'ABC','Test','{"To Do","Done"}','{}')`,
          [project],
        )
        const c = context(
          db,
          { id: actor, name: 'Test', type: 'human', status: 'active', role: 'admin', capabilities: [] },
          { id: ws, name: 'Test', role: 'admin' },
        )
        const routes = new Map<string, Parameters<Register>[2]>()
        register((method, path, f) => routes.set(method + path, f))
        const submit = async (input: string) => {
          c.body = { csv: input, mode: 'csv', source, projectId: project }
          const report = (await routes.get('POST/imports')!(c)) as { id: string; status: string }
          c.params = { id: report.id }
          c.body = {}
          return report
        }
        const action = (a: string) => routes.get(`POST/imports/:id/${a}`)!(c)
        const report = () => routes.get('GET/imports/:id')!(c)
        const run = async () => {
          await action('confirm')
          await tick(c)
          await tick(c)
          return report()
        }
        c.admin = false
        await expect(submit(csv)).rejects.toMatchObject({ status: 403 })
        c.admin = true
        expect(await submit(csv)).toMatchObject({ status: 'preview', total: 3 })
        await action('confirm')
        await action('pause')
        await tick(c)
        expect((await db.query('select from issues')).rowCount).toBe(0)
        await action('resume')
        await tick(c)
        await tick(c)
        const job = await report()
        expect(job, JSON.stringify(job)).toMatchObject({ status: 'completed', created: 3, failed: 0 })
        const parent = await c.issue('ABC-10'),
          child = await c.issue('ABC-12'),
          blocker = await c.issue('ABC-14')
        expect(child).toMatchObject({
          parentId: parent.id,
          blockedBy: [blocker.id],
          assigneeId: null,
          fields: { jira: { assignee: { id: 'bot', actorId: null } } },
        })
        await submit(csv)
        expect(await run()).toMatchObject({ skipped: 3 })
        expect((await db.query(`select from records where kind='comment'`)).rowCount).toBe(2)
        expect((await db.query(`select from events where action not like 'import.%'`)).rowCount).toBe(0)
        expect((await db.query(`select from records where kind='notification'`)).rowCount).toBe(0)
        await c.update(child.id, { title: 'Local' })
        await submit(csv.replace('Sub, task', 'Changed').replace(',Parent,', ',Updated parent,'))
        expect(await run()).toMatchObject({ conflicts: 1, updated: 1 })
        expect((await c.issue(child.id)).title).toBe('Local')
        const dir = await mkdtemp(join(tmpdir(), 'jira-test-'))
        vi.stubEnv('FILE_ROOT', dir)
        vi.stubEnv('IMPORT_SECRET', randomUUID())
        let denied = true
        const mock = vi.spyOn(jira, 'reader').mockReturnValue(async (_, file) => {
          if (file) {
            if (denied) throw new ImportError('Jira HTTP 403')
            return Buffer.from('proof')
          }
          return Buffer.from(
            JSON.stringify({
              total: 1,
              issues: [
                {
                  key: 'ABC-10',
                  id: '8',
                  changelog: { histories: [{ id: '4', items: [{ field: 'status', toString: 'Done' }] }] },
                  fields: {
                    summary: 'API issue',
                    worklog: { worklogs: [{ id: '3', timeSpentSeconds: 30 }] },
                    attachment: [{ filename: 'proof.txt', id: '7', size: 5 }],
                    comment: { comments: [{ id: '1', body: 'From Jira' }] },
                  },
                },
              ],
            }),
          )
        })
        try {
          const token = randomUUID(),
            email = 'test@example.test'
          c.body = { mode: 'api', source, projectId: project, url: options.url, projectKey: 'ABC', email, token }
          const api = (await routes.get('POST/imports')!(c)) as { id: string }
          c.params = { id: api.id }
          c.body = {}
          expect(JSON.stringify((await db.query('select * from jira_jobs where id=$1', [api.id])).rows)).not.toContain(
            token,
          )
          await tick(c)
          expect(await report()).toMatchObject({
            status: 'preview',
            rows: [{ warnings: expect.arrayContaining([expect.stringContaining('occupied')]) }],
          })
          expect(await run()).toMatchObject({ failed: 1, rows: [{ error: expect.stringContaining('403') }] })
          denied = false
          c.body = { token, email }
          await action('retry')
          await tick(c)
          await tick(c)
          expect(await report()).toMatchObject({ status: 'completed', failed: 0 })
          const records = (
            await db.query(
              `select kind,id from records where issue_id=(select issue_id from jira_sources where origin=$1) order by kind`,
              [source + ':' + options.url],
            )
          ).rows
          expect(records.map((r) => r.kind)).toEqual(['attachment', 'comment', 'history', 'worklog'])
          c.params = { id: records[0].id }
          expect((await download(c)).file.toString()).toBe('proof')
          expect((await c.issue('ABC-10')).title).toBe('Updated parent')
          c.params = { id: api.id }
        } finally {
          mock.mockRestore()
          vi.unstubAllEnvs()
          await rm(dir, { recursive: true, force: true })
        }
        await db.query(`select set_config('app.workspace_id',$1,true)`, [randomUUID()])
        await expect(report()).rejects.toMatchObject({ status: 404 })
        for (const table of ['jira_rows', 'jira_jobs', 'jira_sources', 'jira_records'])
          expect((await db.query('select from ' + table)).rowCount).toBe(0)
      } finally {
        await db.query('rollback')
        db.release()
        await pool.end()
      }
    },
  )
})
