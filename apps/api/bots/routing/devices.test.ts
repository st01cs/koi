import { randomBytes, randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { test, expect } from 'vitest'
import { context, type Context } from '../../core.ts'
import { registerDevices, device, digest } from './devices.ts'

const database = process.env.DATABASE_URL
const local = database && ['localhost', '127.0.0.1'].includes(new URL(database).hostname)
test.skipIf(!local)(
  'browser approval binds active owner and workspace, cannot be exchanged by manual code, cancelled, expired or reused',
  async () => {
    const pool = new Pool({ connectionString: database })
    const db = await pool.connect()
    try {
      const space = randomUUID(),
        ownerId = randomUUID()
      await db.query('begin')
      await db.query(`select set_config('app.workspace_id',$1,true),set_config('app.actor_id',$2,true)`, [
        space,
        ownerId,
      ])
      await db.query(`insert into spaces(id,name,bot_model) values(tenant(),'Synthetic',true)`)
      await db.query(`insert into members(actor_id,name,type,role) values(principal(),'Owner','human','admin')`)
      const c = context(
        db,
        { id: ownerId, name: 'Owner', role: 'admin', type: 'human', status: 'active', capabilities: [] },
        { id: space, name: 'Synthetic', role: 'admin', botModel: true },
      )
      let register!: (c: Context) => Promise<unknown>
      registerDevices((method, path, fn) => {
        if (method === 'POST' && path === '/devices') register = fn
      })
      for (const outcome of ['confirm', 'cancel', 'expire', 'suspend']) {
        const verifier = randomBytes(32).toString('hex'),
          reviewProof = digest(verifier),
          browserChallenge = digest(reviewProof)
        c.body = { name: 'Device', purpose: 'personal', browserChallenge }
        await db.query(`select set_config('app.actor_id',$1,true)`, [ownerId])
        const registered = (await register(c)) as { id: string }
        expect(registered).not.toHaveProperty('pairCode')
        const pair = (body: object) => device(db, space, registered.id, 'pair', body)
        const review = { step: 'review', reviewProof }
        const confirm = { step: 'confirm', verifier, ownerId, purpose: 'personal', alias: 'Device' }
        await expect(device(db, randomUUID(), registered.id, 'pair', review)).rejects.toMatchObject({ status: 403 })
        await expect(pair({ pairCode: reviewProof })).rejects.toMatchObject({ status: 403 })
        await expect(pair({ ...confirm, verifier: browserChallenge })).rejects.toMatchObject({ status: 403 })
        await expect(pair({ ...confirm, ownerId: randomUUID() })).rejects.toMatchObject({ status: 403 })
        const summary = await pair(review)
        expect(summary).toMatchObject({ ownerId, ownerName: 'Owner', workspaceName: 'Synthetic', alias: 'Device' })
        expect(summary).not.toHaveProperty('credential')
        if (outcome === 'cancel') await pair({ step: 'cancel', reviewProof })
        if (outcome === 'expire')
          await db.query('update routing_devices set pair_until=clock_timestamp() where id=$1', [registered.id])
        if (outcome === 'suspend') await db.query(`update members set status='disabled' where actor_id=$1`, [ownerId])
        if (outcome === 'confirm') expect(await pair(confirm)).toHaveProperty('credential')
        await expect(pair(confirm)).rejects.toMatchObject({ status: 403 })
        await expect(pair(review)).rejects.toMatchObject({ status: 403 })
      }
    } finally {
      await db.query('rollback')
      db.release()
      await pool.end()
    }
  },
)
