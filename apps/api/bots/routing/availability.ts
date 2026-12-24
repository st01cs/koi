import type { z } from 'zod'
import type { report } from '../../../../packages/operations/routing.ts'

export type Environment = Omit<z.infer<typeof report>, 'credential' | 'chatResult'>
export type Placement = {
  agentId: string
  profile: string
  fingerprint: string
  manual: boolean
  purpose: string
  trust: number
  online: boolean
  paused: boolean
  draining: boolean
  detached: boolean
  report: Environment | null
}

export function localBlock(p: Placement, existing = false) {
  if (p.detached) return 'DETACHED'
  if (!existing && p.draining) return 'DRAINING'
  if (!existing && p.paused) return 'PAUSED'
  const r = p.report
  if (!p.online || !r) return 'DEVICE_OFFLINE'
  if (!p.manual) {
    const profile = r.profiles?.find((x) => x.key === p.profile)
    if (!profile) return 'PROFILE_MISSING'
    if (profile.fingerprint !== p.fingerprint) return 'PROFILE_CHANGED'
    if (profile.status !== 'ready') return 'ACCOUNT_UNAVAILABLE'
    if (!r.approvedAgents?.includes(p.agentId)) return 'LOCAL_APPROVAL_REQUIRED'
  }
  if (r.homeSync?.some((h) => h.agentId === p.agentId && h.state === 'conflict')) return 'HOME_CONFLICT'
  if ((!existing || p.manual) && (!r.accepting || r.paused)) return 'DEVICE_REFUSED'
  const trusted =
    p.trust === 3 && ['personal', 'dedicated'].includes(p.purpose) && r.approvedAgents?.includes(p.agentId)
  if (!p.trust || (!r.isolated && !trusted)) return 'ISOLATION_REQUIRED'
  return null
}

export const placementFields = `p.profile,p.fingerprint,p.manual,p.is_default as "isDefault",p.policy,d.purpose,d.trust,d.report,
 (p.state='detached' or l.state='detached') detached,(p.state='draining' or l.state='draining') draining,
 coalesce(greatest(p.paused_until,l.paused_until,d.paused_until)>now(),false) paused,
 coalesce(not d.revoked and d.valid_until>clock_timestamp() and d.last_seen>clock_timestamp()-interval '2 minutes',false) as online`
