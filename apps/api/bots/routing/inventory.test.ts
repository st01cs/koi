import { expect, it } from 'vitest'
import { overview } from './inventory.ts'

it('AC-RUN-21 exposes only the current online Agent’s allowlisted background reason', () => {
  const row = {
    agentId: 'current',
    online: true,
    manual: false,
    background: true,
    runnerId: 'runner',
    botId: 'bot',
    botName: 'Bot',
    profile: 'local',
    fingerprint: 'account',
    purpose: 'personal',
    trust: 1,
    paused: false,
    draining: false,
    detached: false,
    engine: 'codex',
    model: 'local',
    name: 'Agent',
    state: 'active',
    version: 1,
    policy: 'follow',
    isDefault: true,
    scopeId: null,
    workspaceScope: null,
    repository: null,
    mode: 'scratch',
    enabled: true,
    connected: true,
    active: true,
    dailyRuns: 20,
    dailyExceeded: false,
    activeRuns: 0,
    pausedUntil: null,
    ownPause: false,
    bindings: [{ bindingId: 'binding', projectId: 'project', projectKey: 'WEB' }],
    report: {
      accepting: true,
      isolated: true,
      engines: ['codex'],
      tools: [],
      modes: ['scratch'],
      approved: ['binding'],
      approvedAgents: ['current'],
      slots: 1,
      os: 'test',
      arch: 'test',
      profiles: [
        { key: 'local', name: 'Local', engine: 'codex', auth: 'local', status: 'ready', fingerprint: 'account' },
      ],
      backgroundBlocks: [
        { agentId: 'other', reason: 'BACKGROUND_RESOURCE_BLOCKED' },
        { agentId: 'current', reason: 'BACKGROUND_PERMISSION_REQUIRED' },
      ],
    },
  } satisfies Parameters<typeof overview>[0]
  const result = overview(row)
  expect(result.capabilities.work).toBe(true)
  expect(result.backgroundReason).toBe('BACKGROUND_PERMISSION_REQUIRED')
  expect(result).not.toHaveProperty('report')
  expect(JSON.stringify(result)).not.toContain('BACKGROUND_RESOURCE_BLOCKED')
  expect(overview({ ...row, online: false }).backgroundReason).toBeNull()
  expect(overview({ ...row, agentId: 'unknown' }).backgroundReason).toBeNull()
  expect(overview({ ...row, report: { ...row.report, backgroundAgents: ['current'] } }).backgroundReason).toBeNull()
  Object.assign(row.report.backgroundBlocks[1]!, { reason: 'private device detail' })
  expect(overview(row).backgroundReason).toBeNull()
})
