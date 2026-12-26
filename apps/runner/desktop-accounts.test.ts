import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { createAccounts, linkId } from './desktop-accounts.ts'
import { newSecretRef, openStore } from './desktop-store.ts'

test('isolates Keychain references by pairing generation and requires verification before deletion', async ({
  onTestFinished,
}) => {
  const root = mkdtempSync('/tmp/koi-account-')
  const store = openStore(root)
  onTestFinished(() => {
    store.close()
    rmSync(root, { recursive: true })
  })
  const c = {
    deviceId: randomUUID(),
    baseUrl: 'https://synthetic.invalid',
    ownerId: randomUUID(),
    workspace: randomUUID(),
    purpose: 'personal' as const,
    alias: 'Synthetic',
    secretRef: newSecretRef(),
  }
  store.saveConnection(c)
  let verified = false
  const vault = new Map<string, unknown>()
  const accounts = createAccounts(
    store,
    async () => verified,
    async (op, key, value) => {
      if (op === 'get') return vault.get(key)
      if (op === 'delete') return vault.delete(key)
      return vault.set(key, value)
    },
  )
  const input = { action: 'addAccount', engine: 'codex', name: 'test', connection: linkId(c), token: randomUUID() }
  await expect(accounts.handle(input)).rejects.toThrow('DENIED')
  expect(vault.size).toBe(0)
  verified = true
  await accounts.handle(input)
  const entry = accounts.list()[0]!
  expect(await accounts.read(entry)).toBe(input.token)
  expect(readFileSync(join(root, 'desktop.sqlite')).includes(input.token)).toBe(false)
  store.rotateSecret(c.secretRef, newSecretRef())
  await expect(accounts.read(entry)).rejects.toThrow('STALE')
  const remove = { action: 'deleteAccount', id: entry.id }
  verified = false
  await expect(accounts.handle(remove)).rejects.toThrow('DENIED')
  verified = true
  await accounts.handle(remove)
  expect(vault.size).toBe(0)
  expect(accounts.list()).toEqual([])
})
