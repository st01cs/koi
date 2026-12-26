import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { references, verifyArtifact } from './check.ts'
import { proposalScope, propose } from './proposal.ts'
import { manifestFor, save } from './vault.ts'

// Trusted, local operator input only. Never expose this interface as an agent tool or an HTTP endpoint.
const path = z.string().min(1)
const storage = { repo: path, vault: path }
const request = z.discriminatedUnion('action', [
  z.strictObject({
    ...storage,
    action: z.literal('save'),
    tree: path,
    base: z.string(),
    source: z.uuid(),
    paths: z.array(z.string()).min(1),
  }),
  z.strictObject({ ...storage, action: z.literal('verify'), digest: z.string(), index: z.int().nonnegative() }),
  z.strictObject({ ...storage, action: z.literal('propose'), digest: z.string(), scope: proposalScope }),
])

async function main() {
  const input = request.parse(JSON.parse(readFileSync(0, 'utf8')))
  if (input.action === 'save') {
    if (process.argv.length !== 2) throw Error('UNEXPECTED_ARGUMENT')
    const artifact = await save(input)
    return { artifact, artifacts: references(input.vault, artifact.digest) }
  }
  if (process.argv.length !== 3) throw Error('LOCAL_SUITE_REQUIRED')
  const { repo, vault, digest } = input
  const copy = { repo, vault, artifact: manifestFor(vault, digest) }
  const suite = readFileSync(process.argv[2]!, 'utf8')
  if (input.action === 'verify') {
    const check = await verifyArtifact(copy, suite, input.index)
    if (check.result !== 'passed') process.exitCode = 1
    return check
  }
  const proposal = await propose(copy, input.scope, suite)
  if (proposal.state === 'blocked') process.exitCode = 1
  return proposal
}

try {
  console.log(JSON.stringify(await main()))
} catch (error) {
  const reason = error instanceof Error && /^[A-Z_]{3,64}$/.test(error.message) ? error.message : 'LOCAL_ACTION_FAILED'
  console.error(JSON.stringify({ reason }))
  process.exitCode = 1
}
