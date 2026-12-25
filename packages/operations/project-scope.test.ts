import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { agentAction, onboarding, projectScope } from './onboarding.ts'

it('AC-RUN-02 never interprets an empty selection as workspace access', () => {
  const id = randomUUID()
  for (const scope of [
    {},
    { type: 'selected', projectIds: [] },
    { type: 'selected', projectIds: [id, id] },
    { type: 'selected', projectIds: Array.from({ length: 101 }, () => randomUUID()) },
    { type: 'workspace' },
    { type: 'workspace', workspaceId: id, projectIds: [id] },
    { type: 'none', projectIds: [id] },
  ])
    expect(projectScope.safeParse(scope).success).toBe(false)
})

it('AC-RUN-02 the same explicit scope survives both onboarding and remapping', () => {
  const request = { runnerId: randomUUID(), profile: 'local', fingerprint: 'example' }
  for (const scope of [
    { type: 'none' },
    { type: 'selected', projectIds: [randomUUID(), randomUUID()] },
    { type: 'workspace', workspaceId: randomUUID() },
  ]) {
    expect(onboarding.parse({ ...request, projectScope: scope }).projectScope).toEqual(scope)
    expect(agentAction.parse({ action: 'map', projectScope: scope }).projectScope).toEqual(scope)
  }
  expect(onboarding.parse(request).projectScope).toBeUndefined()
})
