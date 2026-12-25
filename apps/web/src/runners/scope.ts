import type { ProjectScope } from '../../../../packages/operations/onboarding.ts'
import type { Project } from '../../../../packages/sdk/index.ts'
import type { Agent, GrantRequest } from './model.ts'

type Source = GrantRequest['scope'] | Agent
export type Choice =
  | { intent: 'chat' }
  | { intent: 'scratch'; scope: Exclude<ProjectScope, { type: 'none' }>; primary?: string }
  | { intent: 'code'; projectId: string; repository: string; mode: 'worktree' | 'checkout'; directWrite: boolean }

export function projectScopeOf(source: Source): ProjectScope {
  return (
    source.projectScope ?? (source.projectId ? { type: 'selected', projectIds: [source.projectId] } : { type: 'none' })
  )
}

export function initialChoice(project: Project | undefined, source?: Source): Choice {
  if (!source)
    return project ? { intent: 'scratch', scope: { type: 'selected', projectIds: [project.id] } } : { intent: 'chat' }
  const scope = projectScopeOf(source)
  if (source.repository)
    return {
      intent: 'code',
      projectId: scope.type === 'selected' && scope.projectIds.length === 1 ? scope.projectIds[0]! : '',
      repository: source.repository,
      mode: source.mode === 'checkout' || ('directWrite' in source && source.directWrite) ? 'checkout' : 'worktree',
      directWrite: false,
    }
  if (scope.type === 'none') return { intent: 'chat' }
  if (
    scope.type === 'selected' &&
    source.projectId &&
    scope.projectIds[0] !== source.projectId &&
    scope.projectIds.includes(source.projectId)
  )
    return { intent: 'scratch', scope, primary: source.projectId }
  return { intent: 'scratch', scope }
}

export function mapping(
  choice: Choice,
): Pick<GrantRequest['scope'], 'mode' | 'repository' | 'projectId' | 'directWrite'> & { projectScope: ProjectScope } {
  if (choice.intent === 'chat') return { mode: 'scratch', projectScope: { type: 'none' } }
  if (choice.intent === 'scratch')
    return { mode: 'scratch', projectScope: choice.scope, ...(choice.primary && { projectId: choice.primary }) }
  return {
    mode: choice.mode,
    projectScope: { type: 'selected', projectIds: [choice.projectId] },
    repository: choice.repository,
    directWrite: choice.mode === 'checkout' && choice.directWrite,
  }
}

export function scopeVisible(scope: ProjectScope, projects: Project[], workspace: string | undefined) {
  if (scope.type === 'workspace') return !!workspace && scope.workspaceId === workspace
  return (
    scope.type === 'none' ||
    (scope.projectIds.length > 0 && scope.projectIds.every((id) => projects.some((p) => p.id === id)))
  )
}

export function allowsProject(agent: Agent, projectId: string, workspace: string | undefined, bindingId?: string) {
  const scope = projectScopeOf(agent)
  if (scope.type === 'none') return false
  if (scope.type === 'workspace' && (!workspace || workspace !== scope.workspaceId || agent.repository)) return false
  if (
    scope.type === 'selected' &&
    (!scope.projectIds.includes(projectId) || (agent.repository && scope.projectIds.length !== 1))
  )
    return false
  return (
    !agent.bindings ||
    agent.bindings.some(
      (binding) =>
        binding.projectId === projectId && binding.approved && (!bindingId || binding.bindingId === bindingId),
    )
  )
}
