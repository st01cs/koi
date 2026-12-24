import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import type { Profile } from '../../../../packages/operations/onboarding.ts'
import { type Actor, Client } from '../../../../packages/sdk/index.ts'
import { type Lang, Language } from '../ui.tsx'
import { Checks } from './diagnostics.tsx'
import { mapping } from './Environment.tsx'
import { firstStep, type Onboarding, type Runner } from './model.ts'
import RunnerSettings from './RunnerSettings.tsx'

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
it('requests no project by default, scopes non-code work separately and requires explicit direct writes', () => {
  const f = new FormData()
  const project = { id: 'space-project', key: 'WEB', name: 'Web', statuses: [], transitions: {} }
  expect(mapping(f, project)).toEqual({ mode: 'scratch' })
  f.set('repository', '@project')
  expect(mapping(f, project)).toEqual({ mode: 'scratch', projectId: 'space-project' })
  f.set('repository', 'approved')
  expect(mapping(f, project)).toEqual({
    mode: 'worktree',
    projectId: 'space-project',
    repository: 'approved',
    directWrite: false,
  })
  f.set('directWrite', 'on')
  expect(mapping(f, project)).toEqual({
    mode: 'checkout',
    projectId: 'space-project',
    repository: 'approved',
    directWrite: true,
  })
})
function settings(device: Runner, lang: Lang = 'en') {
  const client = new Client({ version: 'v2', workspace: 'test' })
  const actor: Actor = { id: 'me', role: 'member', name: 'Member', status: 'active', capabilities: [], type: 'human' }
  const bot: Actor = { ...actor, id: 'bot', name: 'Editor', type: 'bot' }
  const queries = new QueryClient()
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
    scope: { directWrite: true, repository: 'approved', background: true, dailyRuns: 20 },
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
