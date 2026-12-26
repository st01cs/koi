import { reworkContext } from '../../../../../packages/operations/delivery.ts'
import type { Context } from '../../../core.ts'

// Both dispatch paths read the same latest delivery. Never search backwards for an older match.
const current = `i.assignment='accepted' and s.issue_id=i.id and s.actor_id=i.assignee_id
  and s.kind='submission' and s.data->>'status'='changes' and s.data->'revision'=to_jsonb(i.revision)
  and not exists(select from records later where later.issue_id=i.id and later.kind='submission' and later.id>s.id)
  and r.issue_id=i.id and r.kind='review' and r.id::text=s.data->>'reviewId' and r.actor_id<>s.actor_id
  and r.data->>'submissionId'=s.id::text and r.data->'version'=s.data->'version'
  and r.data->'revision'=s.data->'revision' and r.data->>'decision'='changes' and r.data->>'comment' ~ '\\S'`

// Only a protected: artifact requests exact restoration. Ordinary feedback can include
// workspace, diff and runner references that do not identify a protected copy.
const delivery = `records s,records r,
  lateral (select array(select ref from jsonb_array_elements_text(s.data->'artifacts') ref
    where ref like 'protected:%') as refs) code
  where ${current}`

// Correlate with the issue i, candidate binding b and current device report d.
// The vault is local. A different binding has no grant to read the original copy.
export const reworkBlock = `(select case
  when d.report->'supportsRework' is distinct from 'true'::jsonb then 'REWORK_UNSUPPORTED'
  when cardinality(code.refs)=0 and not (s.data ? 'protectedDigest') then null
  when cardinality(code.refs)<>1 or code.refs[1] !~ '^protected:[a-f0-9]{64}$'
    or (s.data ? 'protectedDigest' and code.refs[1] is distinct from 'protected:'||(s.data->>'protectedDigest'))
    then 'REWORK_SOURCE_INVALID'
  when d.report->'supportsExactRestore' is distinct from 'true'::jsonb then 'EXACT_RESTORE_UNSUPPORTED'
  when not exists(select from runs original where original.issue_id=i.id and original.actor_id=s.actor_id
    and original.id::text=s.data->>'runId' and original.revision=i.revision
    and original.data->>'runnerId'=b.runner_id::text and original.data->>'bindingId'=b.id::text
    and original.data->'bindingGeneration'=to_jsonb(b.generation)) then 'REWORK_SOURCE_UNAVAILABLE'
  end from ${delivery})`

export const currentRework = `exists(select from events e,records s,records r
  where e.id=w.source_id and e.issue_id=i.id and e.actor_id=r.actor_id and e.action='review.completed'
    and e.data#>'{rework,issueVersion}'=to_jsonb(i.version) and e.data->'revision'=to_jsonb(i.revision)
    and e.data->>'submissionId'=s.id::text and e.data->>'reviewId'=r.id::text and e.data->'version'=s.data->'version'
    and ${current})`

export async function reworkForLease(c: Context, issueId: string) {
  const { rows } = await c.db.query(
    `select s.id as "submissionId",r.id as "reviewId",s.data->'version' as version,r.data->>'comment' as comment,
      s.data->>'summary' as summary,s.data->'artifacts' as artifacts,s.data->'evidence' as evidence,s.data->>'limitations' as limitations,
      case when cardinality(code.refs)>0 then jsonb_build_object('runId',s.data->>'runId','digest',split_part(code.refs[1],':',2)) end as source
    from issues i,${delivery} and i.id=$1 and i.assignee_id=principal()`,
    [issueId],
  )
  if (!rows.length) return
  const { limitations, source, ...required } = rows[0]
  return reworkContext.parse({ ...required, limitations: limitations ?? undefined, ...(source && { source }) })
}
