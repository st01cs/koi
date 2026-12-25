import { reworkContext } from '../../../../../packages/operations/delivery.ts'
import type { Context } from '../../../core.ts'

// Both dispatch paths read the same latest delivery. Never search backwards for an older match.
const current = `i.assignment='accepted' and s.issue_id=i.id and s.actor_id=i.assignee_id
  and s.kind='submission' and s.data->>'status'='changes' and s.data->'revision'=to_jsonb(i.revision)
  and not exists(select from records later where later.issue_id=i.id and later.kind='submission' and later.id>s.id)
  and r.issue_id=i.id and r.kind='review' and r.id::text=s.data->>'reviewId' and r.actor_id<>s.actor_id
  and r.data->>'submissionId'=s.id::text and r.data->'version'=s.data->'version'
  and r.data->'revision'=s.data->'revision' and r.data->>'decision'='changes' and r.data->>'comment' ~ '\\S'`

export const needsRework = `exists(select from records s,records r where ${current})`

export const currentRework = `exists(select from events e,records s,records r
  where e.id=w.source_id and e.issue_id=i.id and e.actor_id=r.actor_id and e.action='review.completed'
    and e.data#>'{rework,issueVersion}'=to_jsonb(i.version) and e.data->'revision'=to_jsonb(i.revision)
    and e.data->>'submissionId'=s.id::text and e.data->>'reviewId'=r.id::text and e.data->'version'=s.data->'version'
    and ${current})`

export async function reworkForLease(c: Context, issueId: string) {
  const { rows } = await c.db.query(
    `select s.id as "submissionId",r.id as "reviewId",s.data->'version' as version,r.data->>'comment' as comment,
      s.data->>'summary' as summary,s.data->'artifacts' as artifacts,s.data->'evidence' as evidence,s.data->>'limitations' as limitations
    from issues i,records s,records r where i.id=$1 and i.assignee_id=principal() and ${current}`,
    [issueId],
  )
  if (!rows.length) return
  const { limitations, ...required } = rows[0]
  return reworkContext.parse(limitations === null ? required : rows[0])
}
