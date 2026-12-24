import { Client, type Pool } from 'pg'

// Run after pg_restore and before the isolated target can serve requests. Keep the
// authoritative database frozen through cutover. Never infer deletions from the dump.
export async function reconcileErasures(source: string, target: Pool) {
  const live = new Client({ connectionString: source })
  await live.connect()
  try {
    const db = await target.connect()
    try {
      await db.query('begin')
      await db.query('set local row_security=off')
      if (!(await db.query(`select to_regclass('public.bot_memories') as memories`)).rows[0].memories) {
        await db.query('commit')
        return 0
      }
      // Restoring an old image cannot prove that a previously issued credential is still valid.
      // Invalidate sessions and execution capabilities on the offline target, never on the source.
      await db.query(`delete from credentials; delete from confirmations;
        delete from "session"; delete from "verification";
        update au_bindings set pair_hash=null,key_hash=null,status='revoked';
        update routing_devices set revoked=true,pair_digest=null,credential_digest=null,generation=generation+1,report=null;
        delete from bot_dispatches;
        update runs set status='canceled',lease_until=clock_timestamp(),updated_at=now() where status in ('running','suspended')`)
      await live.query('begin read only')
      await live.query('set local row_security=off')
      const { rows } = await live.query('select workspace_id,bot_id,id,erased_at from bot_memory_erasures')
      await db.query('lock bot_memory_erasures,bot_memories in access exclusive mode nowait')
      const result = await db.query(
        `insert into bot_memory_erasures(workspace_id,bot_id,id,erased_at)
        select d.* from jsonb_to_recordset($1::jsonb) d(workspace_id uuid,bot_id uuid,id uuid,erased_at timestamptz)
        join bots b on b.workspace_id=d.workspace_id and b.actor_id=d.bot_id on conflict do nothing`,
        [JSON.stringify(rows)],
      )
      const stale = await db.query(`select from bot_memory_erasures e where
        exists(select from bot_memories m where (m.workspace_id,m.bot_id,m.id)=(e.workspace_id,e.bot_id,e.id)) or
        exists(select from bot_memory_history h where (h.workspace_id,h.bot_id,h.id)=(e.workspace_id,e.bot_id,e.id)) or
        exists(select from bot_skills s where (s.workspace_id,s.bot_id,s.memory_id)=(e.workspace_id,e.bot_id,e.id)) limit 1`)
      if (stale.rowCount) throw Error('Restored database contains erased memory')
      await db.query('commit')
      return result.rowCount ?? 0
    } catch (error) {
      await db.query('rollback')
      throw error
    } finally {
      db.release()
    }
  } finally {
    await live.end()
  }
}
