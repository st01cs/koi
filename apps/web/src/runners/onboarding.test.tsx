import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import type { Profile } from '../../../../packages/operations/onboarding.ts'
import { type Actor, Client } from '../../../../packages/sdk/index.ts'
import { routingReasons } from '../bots/routingReasons.ts'
import { type Lang, Language } from '../ui.tsx'
import { Checks, Readiness, WorkStatus } from './diagnostics.tsx'
import { canMap, Environment, ScopeSummary } from './Environment.tsx'
import { type Agent, firstStep, type GrantRequest, type Onboarding, type Runner } from './model.ts'
import RunnerSettings from './RunnerSettings.tsx'
import { allowsProject, type Choice, initialChoice, mapping } from './scope.ts'

const profile: Profile = {
  key: 'local',
  name: 'Builder',
  engine: 'codex',
  auth: 'local',
  status: 'ready',
  fingerprint: 'account-a',
}
const report: NonNullable<Runner['report']> = {
  profiles: [profile],
  os: 'Synthetic',
  arch: 'Test',
  slots: 1,
  modes: ['scratch'],
  engines: ['codex'],
  accepting: true,
  isolated: true,
  tools: [],
}
const runner: Runner = {
  id: 'one',
  name: 'Studio',
  purpose: 'personal',
  trust: 1,
  ownerId: 'me',
  owned: true,
  online: true,
  paused: false,
  pausedUntil: null,
  revoked: false,
  paired: true,
  slots: 1,
  scanRequested: false,
  validUntil: null,
  lastSeen: null,
  report,
  activeRuns: 0,
  requests: [],
  bots: [],
}
const data: Onboarding = { devices: [runner], agents: [], requests: [], draft: null, links: [] }
const draft = { step: 3, runnerId: 'one', profile: 'local', fingerprint: 'account-a', name: 'Writer' }

it('takes a single eligible profile to confirmation without granting consent', () => {
  expect(firstStep(data, null)).toEqual({ ...draft, name: 'Builder' })
  expect(firstStep({ ...data, devices: [runner, { ...runner, id: 'offline', online: false }] }, null)).toEqual({
    ...draft,
    name: 'Builder',
  })
  expect(firstStep({ ...data, devices: [runner, { ...runner, id: 'two' }] }, null)).toEqual({ step: 1 })
})
it('requires an explicit choice with multiple accounts and refuses stale draft shortcuts', () => {
  const multiple = {
    ...runner,
    report: { ...report, profiles: [profile, { ...profile, key: 'other', status: 'login' as const }] },
  }
  expect(firstStep({ ...data, devices: [multiple] }, null)).toEqual({ step: 2, runnerId: 'one' })
  expect(firstStep(data, draft)).toEqual(draft)
  expect(firstStep(data, { ...draft, fingerprint: 'changed' })).toEqual({ step: 2, runnerId: 'one' })
  for (const state of [{ online: false }, { paused: true }, { revoked: true }, { owned: false }]) {
    expect(firstStep({ ...data, devices: [{ ...runner, ...state }] }, draft)).toEqual({ step: 1 })
  }
})
const project = { id: 'one-project', key: 'WEB', name: 'Web', statuses: [], transitions: {} }
const other = { ...project, id: 'two-project', key: 'OPS', name: 'Operations' }
const projects = [project, other]
const options = { project, projects, workspace: 'test', d: runner }
const both = { type: 'selected' as const, projectIds: [other.id, project.id] }
const workspace = { type: 'workspace' as const, workspaceId: 'test' }

function environment(choice: Choice, lang: Lang = 'en') {
  return renderToStaticMarkup(
    <Language.Provider value={lang}>
      <Environment {...options} choice={choice} change={() => {}} />
      <ScopeSummary source={mapping(choice)} projects={projects} />
    </Language.Provider>,
  )
}

it('AC-RUN-14 defaults to the current project in scratch, or just chat without a project', () => {
  const scratch = initialChoice(project)
  const chat = initialChoice(undefined)
  expect(mapping(scratch)).toEqual({ mode: 'scratch', projectScope: { type: 'selected', projectIds: [project.id] } })
  expect(mapping(chat)).toEqual({ mode: 'scratch', projectScope: { type: 'none' } })
  expect(initialChoice(project, mapping(chat))).toEqual(chat)
  const html = environment(scratch)
  expect(html).toMatch(/agent-intent-scratch[^>]*checked/)
  expect(html).toMatch(/agent-project-one-project[^>]*checked/)
  expect(html).not.toMatch(/agent-project-two-project[^>]*checked|agent-scope-workspace[^>]*checked|agent-repository/)
  expect(html).toContain('No background access')
  expect(environment(chat)).not.toContain('agent-scope-workspace')
})

it('AC-RUN-20 restores the requested projects rather than replacing them with the current one', () => {
  for (const scope of [both, workspace]) {
    const choice = initialChoice(project, { projectScope: scope, background: true, dailyRuns: 8 })
    expect(mapping(choice)).toEqual({ mode: 'scratch', projectScope: scope })
    expect(canMap({ ...options, choice })).toBe(true)
  }
  const requested = { projectId: project.id, projectScope: both, mode: 'scratch' as const }
  expect(mapping(initialChoice(other, requested))).toEqual(requested)
  const selected = initialChoice(project, { projectScope: both })
  expect(canMap({ ...options, choice: selected, projects: [project] })).toBe(false)
  expect(canMap({ ...options, choice: { intent: 'scratch', scope: { type: 'selected', projectIds: [] } } })).toBe(false)
  const all = initialChoice(project, { projectScope: workspace })
  expect(canMap({ ...options, choice: all, workspace: 'another' })).toBe(false)
  expect(environment(all, 'zh')).toContain('包括未来新建的项目')
  expect(environment(all)).toContain('including future projects')
  expect(environment(all)).not.toMatch(/agent-project-one-project|agent-repository/)
})

it('AC-RUN-15 limits repository work to one project and requires fresh checkout consent', () => {
  const d: Runner = { ...runner, report: { ...report, modes: ['worktree', 'checkout'], repositories: ['approved'] } }
  const repo = { repository: 'approved', projectId: other.id }
  const tree = initialChoice(project, repo)
  expect(mapping(tree)).toEqual({
    mode: 'worktree',
    projectScope: { type: 'selected', projectIds: [other.id] },
    repository: 'approved',
    directWrite: false,
  })
  expect(canMap({ ...options, d, choice: tree })).toBe(true)
  expect(canMap({ ...options, choice: tree })).toBe(false)
  expect(environment(tree)).not.toMatch(/agent-scope-workspace|agent-project-one-project/)
  const choice = initialChoice(project, { ...repo, mode: 'checkout', directWrite: true })
  expect(canMap({ ...options, d, choice })).toBe(false)
  expect(environment(choice)).not.toMatch(/agent-direct-write[^>]*checked/)
  if (choice.intent !== 'code') throw Error('Expected checkout')
  const approved = { ...choice, directWrite: true }
  expect(canMap({ ...options, d, choice: approved })).toBe(true)
  expect(mapping(approved)).toMatchObject({ mode: 'checkout', directWrite: true })
  expect(canMap({ ...options, d, choice: { ...approved, projectId: 'hidden' } })).toBe(false)
})

const agent: Agent = {
  ...draft,
  agentId: 'agent',
  engine: 'codex',
  model: 'local',
  policy: 'follow',
  state: 'active',
  paused: false,
  pausedUntil: null,
  isDefault: true,
  ready: true,
  reason: null,
  activeRuns: 0,
  version: 1,
  background: false,
  dailyRuns: null,
  mode: 'scratch',
  projectId: other.id,
  projectScope: both,
  bindings: [
    { projectId: other.id, projectKey: other.key, bindingId: 'unapproved', approved: false },
    { projectId: project.id, projectKey: project.key, bindingId: 'approved', approved: true },
  ],
  capabilities: { chat: true, work: true, code: false, test: false, push: false, autonomous: false },
}

it('AC-RUN-21 verifies only the current project, agent version and approved route', () => {
  const selected = { agentId: agent.agentId, name: agent.name, bindingId: 'approved', configVersion: 1 }
  const props = { agent, d: runner, project, workspace: 'test', preview: { selected } }
  const status = (changes: Partial<Parameters<typeof Readiness>[0]>) =>
    renderToStaticMarkup(
      <Language.Provider value="en">
        <Readiness {...props} {...changes} />
      </Language.Provider>,
    )
  expect(status({})).toContain('WEB · Work items · Ready')
  expect(status({ project: other })).toContain('Check project access')
  expect(status({ project: undefined })).toContain('Select a project')
  expect(status({ preview: undefined })).toContain('Unverified')
  expect(status({ preview: { selected: null } })).toContain('Check permissions')
  expect(status({ preview: { selected: { ...selected, configVersion: 2 } } })).toContain('Unverified')
  expect(status({ d: undefined })).toContain('Unverified')
  expect(status({ d: { ...runner, online: false } })).toContain('Runner offline')
  expect(status({ d: { ...runner, report: { ...report, scannedAt: '2020-01-01T00:00:00Z' } } })).toContain('Stale scan')
  const background = (changes: Partial<Agent>) => status({ agent: { ...agent, background: true, ...changes } })
  expect(background({})).toContain('Background · Unverified')
  expect(background({ dailyExceeded: true })).toContain('Platform daily limit reached')
  expect(background({ backgroundReason: 'BACKGROUND_PERMISSION_REQUIRED' })).toContain('Background permission missing')
  expect(background({ backgroundReason: 'BACKGROUND_QUOTA_ZERO' })).toContain('Local background quota is zero')
  expect(background({ capabilities: { ...agent.capabilities, autonomous: true } })).toContain('Background · Ready')
})

it('AC-RUN-09 remaps to chat without modifying background grants or limits', () => {
  const choice = initialChoice(project, { ...agent, projectScope: { type: 'none' }, background: true, dailyRuns: 8 })
  expect(mapping(choice)).toEqual({ mode: 'scratch', projectScope: { type: 'none' } })
})

it('AC-RUN-09 distinguishes platform limits from local quotas after work approval', () => {
  const approved: Agent = {
    ...agent,
    background: true,
    dailyRuns: 20,
    bindings: agent.bindings!.filter((b) => b.approved) ?? [],
  }
  const status = (a: Agent) =>
    renderToStaticMarkup(
      <Language.Provider value="en">
        <WorkStatus agent={a} projects={projects} />
      </Language.Provider>,
    )
  for (const text of [status(approved), routingReasons((_, en) => en).BACKGROUND_DENIED]) {
    expect(text).toContain('platform daily limit')
    expect(text).toContain('Agents')
    expect(text).toContain('background approval, resource policy and local quota')
    expect(text).toContain('defaults to 0')
    expect(text).toContain('koi-runner approve')
  }
  expect(status({ ...approved, dailyExceeded: true })).not.toContain('local quota')
  expect(status({ ...approved, capabilities: { ...agent.capabilities, autonomous: true } })).not.toContain(
    'local quota',
  )
})

it('AC-RUN-21 checks the issue project and its local approval rather than the primary project', () => {
  expect(allowsProject(agent, project.id, 'test')).toBe(true)
  expect(allowsProject(agent, project.id, 'test', 'approved')).toBe(true)
  expect(allowsProject(agent, project.id, 'test', 'stale')).toBe(false)
  expect(allowsProject(agent, other.id, 'test')).toBe(false)
  expect(allowsProject(agent, 'outside', 'test')).toBe(false)
  expect(allowsProject({ ...agent, projectScope: { type: 'none' } }, project.id, 'test')).toBe(false)
  const all = { ...agent, projectScope: workspace }
  expect(allowsProject(all, project.id, 'another')).toBe(false)
  expect(allowsProject(all, project.id, 'test')).toBe(true)
  expect(allowsProject({ ...all, repository: 'repo' }, project.id, 'test')).toBe(false)
  const html = renderToStaticMarkup(
    <Language.Provider value="en">
      <WorkStatus agent={agent} projects={projects} />
    </Language.Provider>,
  )
  expect(html).toContain('WEB · Approved locally')
  expect(html).toContain('OPS · Awaiting local approval')
  expect(html).toContain('koi-runner approve')
  expect(html).not.toMatch(/--project|--agent|one-project|two-project/)
})

function settings(device: Runner, lang: Lang = 'en', admin = false) {
  const client = new Client({ version: 'v2', workspace: 'test' })
  const actor: Actor = {
    id: 'me',
    role: admin ? 'admin' : 'member',
    name: 'Member',
    status: 'active',
    capabilities: [],
    type: 'human',
  }
  const bot: Actor = { ...actor, id: 'bot', name: 'Editor', type: 'bot' }
  const queries = new QueryClient()
  queries.setQueryData(['test', '/projects'], { items: projects })
  queries.setQueryData(['test', 'me', '/devices'], { items: [device] })
  return renderToStaticMarkup(
    <QueryClientProvider client={queries}>
      <Language.Provider value={lang}>
        <RunnerSettings {...{ client, actor, actors: [actor, bot] }} />
      </Language.Provider>
    </QueryClientProvider>,
  )
}
it('does not present hidden counts, environment aliases or management controls to a shared-device viewer', () => {
  const html = settings({
    ...runner,
    purpose: 'shared',
    owned: false,
    ownerId: 'other',
    activeRuns: 17,
    bots: [{ id: 'secret', name: 'Restricted Bot' }],
    report: { ...report, repositories: ['private-alias'] },
  })
  expect(html).toContain('Studio')
  expect(html).not.toMatch(/Restricted Bot|private-alias|17 running|runner-pause|runner-rotate|runner-revoke/)
})
it('shows the request scope, permits only outstanding owner grants and prevents expired review', () => {
  const request = {
    id: 'request',
    botId: 'bot',
    runnerId: 'one',
    profile: 'local',
    name: 'Review',
    status: 'pending' as const,
    grants: ['device'],
    required: ['device', 'account', 'project'],
    scope: { projectId: other.id, directWrite: true, repository: 'approved', background: true, dailyRuns: 20 },
    expiresAt: '2999-01-01T00:00:00Z',
  }
  const html = settings({ ...runner, requests: [request] })
  expect(html).toContain('approved')
  expect(html).toContain('Direct checkout writes')
  expect(html).toContain('20 runs/day')
  expect(html).toContain('grant-account')
  expect(html).not.toMatch(/grant-project|grant-device/)
  expect(settings({ ...runner, requests: [{ ...request, expiresAt: '2020-01-01T00:00:00Z' }] })).not.toContain(
    'grant-account',
  )
})

it('shows Home sync separately from local approval and never treats missing sync as success', () => {
  const agent = { profile: profile.key, ready: false, reason: 'LOCAL_APPROVAL_REQUIRED' }
  function checks(homeSync?: 'pending' | 'synced' | 'conflict') {
    return renderToStaticMarkup(
      <Language.Provider value="en">
        <Checks d={runner} agent={homeSync ? { ...agent, homeSync } : agent} />
      </Language.Provider>,
    )
  }
  expect(checks()).toContain('Bot Home · Unverified')
  expect(checks('pending')).toContain('Waiting for device sync')
  expect(checks('pending')).toContain('Saving quota does not grant approval')
  expect(checks('synced')).toContain('Bot Home · Synced')
  expect(checks('synced')).toContain('koi-runner approve')
  expect(checks('conflict')).toContain('Conflict. Check the local copy')
})

it.each([
  ['zh', '请在设备上运行 koi-runner scan 查看原因'],
  ['en', 'Run koi-runner scan on the device to see why'],
] as const)('AC-RUN-21 explains how to diagnose unsupported profiles in %s', (lang, instruction) => {
  const html = settings({ ...runner, report: { ...report, profiles: [{ ...profile, status: 'unsupported' }] } }, lang)
  expect(html).toContain(instruction)
  expect(html).not.toMatch(/提供商|provider|Runner\s+v?\d+\./i)
  expect(html).not.toMatch(/更新本机工具|升级\s*Codex|Update the local tool|(?:upgrade|update) Codex/i)
})

it('AC-RUN-20 describes the full reviewed grant and blocks incomplete or cross-workspace approvals', () => {
  function approval(scope: GrantRequest['scope']) {
    return settings(
      {
        ...runner,
        requests: [
          {
            id: 'review',
            botId: 'bot',
            runnerId: runner.id,
            name: 'Review',
            profile: 'local',
            status: 'pending',
            grants: ['device', 'account'],
            required: ['device', 'account', 'project'],
            expiresAt: '2999-01-01T00:00:00Z',
            scope,
          },
        ],
      },
      'en',
      true,
    )
  }
  const selected = approval({ projectScope: both })
  expect(selected).toContain('OPS · Operations / WEB · Web')
  expect(selected).toContain('grant-project')
  expect(selected).not.toMatch(/disabled=""[^>]*grant-project|grant-project[^>]*disabled/)
  const space = approval({ projectScope: workspace })
  expect(space).toContain('including future projects')
  expect(space).toContain('No background access')
  for (const projectScope of [
    { ...both, projectIds: [project.id, 'private'] },
    { ...workspace, workspaceId: 'other' },
  ]) {
    const html = approval({ projectScope })
    expect(html).toMatch(/grant-project[^>]*disabled/)
    expect(html).not.toContain('private')
  }
})
