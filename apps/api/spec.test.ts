import { expect, it } from 'vitest'
import { openapi, describe } from './spec.ts'
import { issueSchema } from '../../packages/contracts/index.ts'
it('describes the version contract and rejects incompatible issue responses', () => {
  const doc = openapi({ '/issues/{ref}': { get: describe('GET', '/issues/:ref') } })
  expect(doc.components.schemas.Issue.required).toEqual(
    expect.arrayContaining(['version', 'revision', 'projectId', 'assignment', 'ready']),
  )
  expect(issueSchema.safeParse({ id: 'invalid', version: 'older' }).success).toBe(false)
  expect(describe('PATCH', '/issues/:ref').requestBody?.content['application/json'].schema.properties).toHaveProperty(
    'version',
  )
})
