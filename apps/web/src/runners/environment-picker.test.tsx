import type { ComponentProps, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import type { Profile } from '../../../../packages/operations/onboarding.ts'
import { Language } from '../ui.tsx'
import { firstStep, type Agent, type Onboarding, type Runner, type Step } from './model.ts'
import Wizard from './Wizard.tsx'

vi.mock('../ui.tsx', async (original) => ({
  ...(await original<typeof import('../ui.tsx')>()),
  Modal: ({ children }: { children: ReactNode }) => children,
}))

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

function wizard(snapshot: Onboarding, initial: Step = firstStep(snapshot, null)) {
  const props = {
    data: snapshot,
    initial,
    projects: [],
    bot: { name: 'Writer' },
    client: { workspace: 'test' },
    t: (_: string, en: string) => en,
  } as unknown as ComponentProps<typeof Wizard>
  return renderToStaticMarkup(
    <Language.Provider value="en">
      <Wizard {...props} />
    </Language.Provider>,
  )
}

it('AC-RUN-20 distinguishes the same tool account on two devices and keeps pairing available', () => {
  const html = wizard({ ...data, devices: [runner, { ...runner, id: 'two', name: 'Laptop' }] })
  expect(html).toContain('environment-pick-one-local')
  expect(html).toContain('Studio · Builder')
  expect(html).toContain('environment-pick-two-local')
  expect(html).toContain('Laptop · Builder')
  expect(html).toContain('runner-new')
  expect(html).toContain('Link Runner without granting execution')
})

it('AC-RUN-20 preserves the focused draft and blocks an attached account even after confirmation opens', () => {
  const initial = firstStep(data, null)
  const taken = { ...data, agents: [{ runnerId: 'one', profile: 'local' } as Agent] }
  expect(wizard(taken)).toMatch(/environment-pick-one-local" disabled/)
  expect(wizard(taken)).toContain('profile-refresh')
  expect(wizard(taken, initial)).toMatch(/agent-confirm" disabled/)
  expect(wizard(taken, initial)).not.toContain('agent-consent')
  expect(wizard(data, initial)).toContain('agent-consent')
})

it('keeps offline environments disabled and explains desktop recovery', () => {
  const html = wizard({ ...data, devices: [{ ...runner, online: false }] })
  expect(html).toMatch(/environment-pick-one-local" disabled/)
  expect(html).toContain('Start the Runner in the desktop app')
  expect(html).toContain('runner-new')
})
