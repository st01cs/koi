// node tooling/runner-release.ts candidate.dmg review.json <independently reviewed JSON SHA-256>
// Store each redacted attachment beside review.json under its lowercase SHA-256.
// This verifies the reviewed inventory, not the truth of attestations or Apple's trust chain.
import { createHash } from 'node:crypto'
import { createReadStream, lstatSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'

const text = z.string().trim().min(1)
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const numbered = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => prefix + String(i + 1).padStart(2, '0'))
const components = ['gui', 'service', 'cli', 'runtime', 'native', 'libraries', 'installer', 'update']
const automated = ['unit', 'local-integration', 'postgresql', 'gui-automation']
const tools = ['codex', 'claude-code', 'gemini', 'opencode']
export const requiredChecks = Object.freeze([
  ...numbered('AC-DESK-', 48),
  ...numbered('I', 28),
  ...numbered('AC-RUN-', 24),
  'AC-47',
  'AC-BOT-03',
  'AC-BOT-04',
  'AC-BOT-08',
  'AC-BOT-09',
  'AC-BOT-10',
  'AC-BOT-11',
  'AC-BOT-12',
  'AC-BOT-17',
  'AC-BOT-22',
  'AC-BOT-23',
  'AC-BOT-27',
  'AC-BOT-28',
  ...automated,
  'native-system',
  'manual-visual',
  'physical-macs',
  'distribution',
  ...numbered('prototype-review-P', 16),
  'P0',
  'chat',
  'work-item',
  'restart',
  'offline',
  ...tools.map((tool) => `real-${tool}`),
  ...components.flatMap((component) =>
    ['signature', 'notarization', 'integrity'].map((check) => `${component}-${check}`),
  ),
])
const row = z.strictObject({
  id: text,
  candidateSha256: digest,
  evidenceSha256: digest,
  redacted: z.literal(true),
  status: z.enum(['真实验收通过', '自动化通过']),
  blockers: z.array(text).max(0),
  environment: text,
  role: text,
  prerequisites: text,
  actions: text,
  expected: text,
  actual: text,
  rejection: text,
  recovery: text,
})
const budgets = {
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
}
const version = z.string().regex(/^\d+\.\d+\.\d+$/)
const review = z.strictObject({
  candidateSha256: digest,
  buildType: z.literal('candidate'),
  channel: z.literal('Stable'),
  version,
  serviceVersion: version,
  cliVersion: version,
  build: text,
  source: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  architecture: z.literal('arm64'),
  minimumMacOS: z.literal(14),
  protocol: text,
  compatibilityMatrix: text,
  dataVersion: text,
  adapters: text,
  publisher: text,
  publisherVerified: z.literal(true),
  knownIssues: z.array(text),
  upgrade: text,
  rollback: text,
  notes: z.strictObject({
    features: text,
    fixes: text,
    security: text,
    permissions: text,
    incompatibilities: text,
    migration: text,
    cli: text,
  }),
  physicalMacIds: z.array(text).min(2),
  independentInstall: z.literal(true),
  realTools: z.literal(true),
  continuousHours: z.number().min(72),
  samplingMethod: text,
  fixedLoad: text,
  measurements: z.record(z.enum(Object.keys(budgets)), z.number().nonnegative()),
  deviation: z.strictObject({ reason: text, recommendation: text, reconfirmation: text }).optional(),
  blockers: z.array(text).max(0),
  safetyReview: z.literal('pass'),
  performanceReview: z.literal('pass'),
  checks: z.array(row),
})

class Blocked extends Error {}

function requireFile(path: string) {
  const stat = lstatSync(path)
  if (!stat.isFile() || !stat.size) throw new Blocked('Missing or empty regular file')
  return stat.size
}
async function sha256(path: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

export async function verifyRelease(candidate: string, manifest: string, reviewedSha256: string) {
  if (!candidate.endsWith('.dmg')) throw new Blocked('Expected .dmg')
  const bytes = requireFile(candidate)
  requireFile(manifest)
  const raw = readFileSync(manifest)
  if (createHash('sha256').update(raw).digest('hex') !== reviewedSha256) throw new Blocked('Unreviewed manifest')
  const data = review.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)))
  const actual = await sha256(candidate)
  if (data.candidateSha256 !== actual) throw new Blocked('Candidate mismatch')
  if (data.version !== data.serviceVersion || data.version !== data.cliVersion) throw new Blocked('Version mismatch')
  if (new Set(data.physicalMacIds.map((id) => id.toLowerCase())).size < 2)
    throw new Blocked('Two physical Macs required')
  const overBudget = bytes > 100_000_000 || Object.entries(budgets).some(([key, max]) => data.measurements[key]! > max)
  if (overBudget && !data.deviation) throw new Blocked('Unreviewed budget deviation')
  const pending = new Set(requiredChecks)
  const verified = new Set<string>()
  for (const check of data.checks) {
    if (!pending.delete(check.id)) throw new Blocked('Duplicate or unexpected check')
    if (check.candidateSha256 !== actual) throw new Blocked(`Wrong build: ${check.id}`)
    if (!automated.includes(check.id) && check.status !== '真实验收通过')
      throw new Blocked(`Real evidence required: ${check.id}`)
    const hash = check.evidenceSha256
    if (verified.has(hash)) throw new Blocked(`Reused attachment: ${check.id}`)
    const file = join(dirname(manifest), hash)
    requireFile(file)
    if (hash === actual || hash === reviewedSha256 || (await sha256(file)) !== hash)
      throw new Blocked(`Invalid attachment: ${check.id}`)
    verified.add(hash)
  }
  if (pending.size) throw new Blocked(`Missing checks: ${[...pending].join(', ')}`)
  return { candidateSha256: actual, verifiedChecks: data.checks.length }
}

if (import.meta.main) {
  const [candidate, manifest, pin, ...extra] = process.argv.slice(2)
  try {
    if (candidate === 'digest' && manifest && !pin && !extra.length) {
      requireFile(manifest)
      console.log(await sha256(manifest))
    } else if (candidate && manifest && pin && !extra.length) {
      console.log(JSON.stringify(await verifyRelease(candidate, manifest, pin)))
    } else {
      console.error('Usage: node tooling/runner-release.ts digest file | candidate.dmg review.json reviewed-sha256')
      process.exitCode = 2
    }
  } catch (error) {
    const reason =
      error instanceof z.ZodError
        ? error.issues[0]?.path.join('.')
        : error instanceof Blocked
          ? error.message
          : 'Unreadable release input'
    console.error('Runner release blocked:', reason)
    process.exitCode = 1
  }
}
