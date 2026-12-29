import type { z } from 'zod'
import type { draft, onboarding, ProjectScope } from '../operations/onboarding.ts'
import type { backgroundBlock, report } from '../operations/routing.ts'

export type GrantRequest = {
  id: string
  botId: string
  runnerId: string
  profile: string
  name: string
  status: 'pending' | 'approved' | 'denied' | 'used'
  expiresAt: string
  grants: string[]
  required: string[]
  scope: Omit<z.infer<typeof onboarding>, 'runnerId' | 'profile' | 'fingerprint' | 'consent' | 'makeDefault' | 'name'>
}
type Pause = { paused: boolean; pausedUntil: string | null }
export type Runner = Pause & {
  id: string
  name: string
  grants?: {
    agentId: string
    botId: string
    profile: string
    name: string
    account: boolean
    project: boolean
    background: boolean
  }[]
  ownerId: string
  owned: boolean
  purpose: string
  trust: number
  slots: number
  paired: boolean
  online: boolean
  revoked: boolean
  lastSeen: string | null
  validUntil: string | null
  scanRequested: boolean
  report: Omit<
    z.infer<typeof report>,
    'credential' | 'approved' | 'approvedAgents' | 'backgroundAgents' | 'backgroundBlocks' | 'homeSync' | 'chatResult'
  > | null
  bots: { id: string; name: string }[]
  activeRuns: number
  requests: GrantRequest[]
}
export type Link = Pause & { runnerId: string; state: 'active' | 'draining' | 'detached' }
export type Agent = Link & {
  agentId: string
  profile: string
  name: string
  engine: string
  model: string
  policy: 'follow' | 'fixed' | 'auto'
  isDefault: boolean
  manual?: boolean
  homeSync?: 'pending' | 'synced' | 'conflict'
  ready: boolean
  reason: string | null
  activeRuns: number
  projectScope?: ProjectScope
  bindings?: { projectId: string; bindingId: string; projectKey: string; approved: boolean }[]
  projectId?: string | null
  repository?: string | null
  mode: string
  version: number
  background: boolean
  dailyRuns: number | null
  backgroundReason?: z.infer<typeof backgroundBlock>['reason'] | null
  dailyExceeded?: boolean
  capabilities: Record<'chat' | 'work' | 'code' | 'test' | 'push' | 'autonomous', boolean>
}
export type Draft = z.infer<typeof draft>
export type Onboarding = {
  devices: Runner[]
  links: Link[]
  agents: Agent[]
  draft: Draft | null
  requests: GrantRequest[]
}
export type AttachInput = z.infer<typeof onboarding>
export type AttachResult = { agentId: string; created: boolean } | { pending: true; request: GrantRequest }
