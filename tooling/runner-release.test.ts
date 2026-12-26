import { spawnSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { requiredChecks, verifyRelease } from './runner-release.ts'

const dir = mkdtempSync(join(tmpdir(), 'koi-release-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const candidate = join(dir, 'fixture.dmg')
const manifest = join(dir, 'review.json')
const sha = (value: string) => hash('sha256', value, 'hex')
const candidateSha256 = sha('fixture')
writeFileSync(candidate, 'fixture')
const checks = requiredChecks.map((id) => {
  const evidenceSha256 = sha(id)
  writeFileSync(join(dir, evidenceSha256), id)
  return {
    id,
    evidenceSha256,
    candidateSha256,
    redacted: true,
    status: '真实验收通过',
    blockers: [],
    environment: 'fixture',
    role: 'owner',
    prerequisites: 'install',
    actions: 'exercise',
    expected: 'once',
    actual: 'once',
    rejection: 'denied',
    recovery: 'resumed',
  }
})
const fixture = {
  candidateSha256,
  buildType: 'candidate',
  channel: 'Stable',
  version: '1.0.0',
  serviceVersion: '1.0.0',
  cliVersion: '1.0.0',
  build: '1',
  source: '1'.repeat(40),
  architecture: 'arm64',
  minimumMacOS: 14,
  protocol: '1',
  compatibilityMatrix: '14 arm64',
  dataVersion: '1',
  adapters: '1',
  publisher: 'fixture',
  publisherVerified: true,
  knownIssues: [],
  upgrade: 'install',
  rollback: 'restore',
  notes: {
    features: 'gui',
    fixes: 'none',
    security: 'none',
    permissions: 'local',
    incompatibilities: 'none',
    migration: 'manual',
    cli: 'new',
  },
  physicalMacIds: ['a', 'b'],
  independentInstall: true,
  realTools: true,
  continuousHours: 72,
  samplingMethod: 'fixture',
  fixedLoad: 'idle',
  measurements: {
    coldStartMs: 2000,
    panelMs: 150,
    existingWindowMs: 300,
    firstWindowMs: 1500,
    eventMs: 500,
    serviceCpuPercent: 0.5,
    totalCpuPercent: 1,
    serviceMB: 120,
    closedMB: 200,
    openMB: 350,
  },
  blockers: [],
  safetyReview: 'pass',
  performanceReview: 'pass',
  checks,
}
function save(data: unknown) {
  const raw = JSON.stringify(data)
  writeFileSync(manifest, raw)
  return sha(raw)
}
function cli(...args: string[]) {
  return spawnSync(process.execPath, ['tooling/runner-release.ts', ...args], { encoding: 'utf8' })
}
test('CLI hashes actual bytes and verifies the pinned synthetic inventory only', { timeout: 30000 }, () => {
  expect(cli('digest', candidate).stdout.trim()).toBe(candidateSha256)
  const pin = save(fixture)
  const result = cli(candidate, manifest, pin)
  expect(result.status).toBe(0)
  expect(JSON.parse(result.stdout)).toEqual({ candidateSha256, verifiedChecks: checks.length })
  writeFileSync(manifest, 'private-test-marker')
  for (const value of [pin, sha('private-test-marker')]) {
    const failure = cli(candidate, manifest, value)
    expect(failure.status).toBe(1)
    expect(failure.stderr).not.toContain('private-test-marker')
  }
})
test.each([
  'I01',
  'I28',
  'AC-DESK-44',
  'AC-DESK-48',
  'AC-RUN-24',
  'AC-BOT-27',
  'AC-47',
  'prototype-review-P16',
  'installer-signature',
  'update-notarization',
  'real-gemini',
  'real-opencode',
  'real-claude-code',
  'real-codex',
  'manual-visual',
  'chat',
  'work-item',
])('requires %s', async (id) => {
  const pin = save({ ...fixture, checks: checks.filter((row) => row.id !== id) })
  await expect(verifyRelease(candidate, manifest, pin)).rejects.toThrow()
})
test.each([
  { continuousHours: 71.99 },
  { physicalMacIds: ['a', ' A '] },
  { realTools: false },
  { publisherVerified: false },
  { independentInstall: false },
  { buildType: 'development' },
  { cliVersion: '2.0.0' },
  { blockers: ['secret leak'] },
  { performanceReview: 'failed' },
  { measurements: {} },
  { measurements: { ...fixture.measurements, panelMs: 151 } },
  { candidateSha256: sha('old') },
])('blocks invalid release metadata %#', async (patch) => {
  await expect(verifyRelease(candidate, manifest, save({ ...fixture, ...patch }))).rejects.toThrow()
})
test.each([
  { id: 'I01' },
  { status: '受阻' },
  { status: '自动化通过' },
  { status: '已延期' },
  { candidateSha256: sha('old') },
  { redacted: false },
  { actual: ' ' },
  { blockers: ['data loss'] },
  { evidenceSha256: '../file' },
  { evidenceSha256: sha('missing') },
  { evidenceSha256: sha('I01') },
])('blocks invalid check %#', async (patch) => {
  const pin = save({ ...fixture, checks: [{ ...checks[0], ...patch }, ...checks.slice(1)] })
  await expect(verifyRelease(candidate, manifest, pin)).rejects.toThrow()
})
test('rejects replaced package, symlink and altered attachment even with unchanged review', async () => {
  const replaced = join(dir, 'other.dmg')
  writeFileSync(replaced, 'other')
  await expect(verifyRelease(replaced, manifest, save(fixture))).rejects.toThrow('Candidate mismatch')
  const evidenceSha256 = sha('other')
  const file = join(dir, evidenceSha256)
  const pin = save({ ...fixture, checks: [{ ...checks[0], evidenceSha256 }, ...checks.slice(1)] })
  symlinkSync(replaced, file)
  await expect(verifyRelease(candidate, manifest, pin)).rejects.toThrow('regular file')
  rmSync(file)
  writeFileSync(file, 'modified')
  await expect(verifyRelease(candidate, manifest, pin)).rejects.toThrow('Invalid attachment')
})
