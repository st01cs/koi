import { z } from 'zod'
import { engine, modelName, profile, projectScope, repositoryAlias } from '../../packages/operations/onboarding.ts'
import type { Grant } from './local.ts'

export const selection = z.object({
  botId: z.uuid(),
  agentId: z.uuid(),
  profile: profile.shape.key,
  fingerprint: profile.shape.fingerprint,
  engine,
  model: modelName,
})
const binding = z.object({ bindingId: z.uuid(), projectId: z.uuid(), projectKey: profile.shape.name })
export const assignment = selection.extend({
  name: profile.shape.name.optional(),
  botName: z.string().trim().min(1).max(140).optional(),
  bindingId: z.uuid().nullable(),
  mode: z.enum(['scratch', 'worktree', 'checkout']),
  repository: repositoryAlias.nullish(),
  projectId: z.uuid().nullish(),
  projectScope: projectScope.optional(),
  scopeId: z.uuid().nullish(),
  bindings: z.array(binding).max(10000).optional(),
  background: z.boolean().optional(),
  dailyRuns: z.int().nonnegative().nullish(),
})
export type Assignment = z.infer<typeof assignment>

export function accountGrant(target: z.infer<typeof selection>, grants: Grant[]) {
  const matches = grants.filter((g) => g.botId === target.botId && g.profile === target.profile)
  const g = matches[0]
  if (matches.length === 1 && g?.agentId === target.agentId && g.fingerprint === target.fingerprint) return g
}

// A legacy primary pair is one exact binding, never a fallback for an inconsistent scope.
export function requestedProjects(a: Assignment, workspace: string) {
  const { projectScope: scope, projectId, bindingId, bindings } = a
  if (!scope && !bindings && !a.scopeId) {
    if (!projectId && !bindingId) return []
    if (projectId && bindingId) return [{ projectId, bindingId, projectKey: projectId }]
    return
  }
  if (!scope || !bindings || a.background === undefined) return
  if (scope.type === 'none') return !bindings.length && !projectId && !bindingId ? [] : undefined
  if (scope.type === 'workspace' && (!a.scopeId || scope.workspaceId !== workspace)) return
  if (scope.type === 'selected') {
    if (scope.projectIds.length > 1 && !a.scopeId) return
    if (bindings.some((b) => !scope.projectIds.includes(b.projectId))) return
  }
  if (a.mode !== 'scratch' && (scope.type !== 'selected' || scope.projectIds.length !== 1)) return
  if ((projectId || bindingId) && !bindings.some((b) => b.projectId === projectId && b.bindingId === bindingId)) return
  if (
    new Set(bindings.map((b) => b.bindingId)).size !== bindings.length ||
    new Set(bindings.map((b) => b.projectId)).size !== bindings.length
  )
    return
  return bindings
}

export function approvedProjects(a: Assignment, g: Grant | undefined, workspace: string, isolated: boolean) {
  if (!g?.capabilities.work || g.scopeId !== (a.scopeId ?? undefined) || (!isolated && !g.trustedHost)) return []
  const projects = requestedProjects(a, workspace)
  if (!projects) return []
  const repo = g.repositories[0]
  if (repo) {
    if (
      repo.source.alias !== a.repository ||
      a.mode !== (repo.source.directWrite ? 'checkout' : 'worktree') ||
      (repo.source.directWrite && !isolated)
    )
      return []
  } else if (a.mode !== 'scratch' || a.repository) return []
  const pin = repo ?? g.pinnedBinding
  if (pin) return projects.filter((b) => b.bindingId === pin.bindingId && b.projectId === pin.projectId)
  const scope = g.projectScope
  const requested = a.projectScope
  if (scope.type === 'workspace' && requested?.type === 'workspace' && scope.workspaceId === workspace) return projects
  if (
    scope.type === 'selected' &&
    requested?.type === 'selected' &&
    requested.projectIds.every((id) => scope.projectIds.includes(id))
  )
    return projects
  return []
}

export function allowsBackground(a: Assignment, g: Grant | undefined) {
  if (!a.background || !g?.capabilities.background) return false
  if (g.scopeId) return g.scopeId === a.scopeId
  // Migrated placements have no epoch. Only the exact pair shown at confirmation can opt in.
  const pin = g.pinnedBinding ?? g.repositories[0]
  return !a.scopeId && !!pin && pin.projectId === a.projectId && pin.bindingId === a.bindingId
}
