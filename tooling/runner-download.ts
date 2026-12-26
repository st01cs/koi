import { createHash, createPublicKey, verify } from 'node:crypto'
import { createReadStream, createWriteStream, lstatSync, readFileSync, renameSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pipeline } from 'node:stream/promises'
import { z } from 'zod'

const manifest = z.strictObject({
  kind: z.literal('runner-offline-update-v1'),
  bytes: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
})

class Refusal extends Error {}

function fileSize(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return undefined
  if (!stat.isFile() || stat.nlink !== 1) throw new Refusal('Expected a regular file with one link')
  return stat.size
}

function metadata(path: string) {
  if ((fileSize(path) ?? Infinity) > 16384) throw new Refusal('Missing or oversized metadata')
  return readFileSync(path)
}

async function digest(path: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

export async function acquire(source: string, review: string, signature: string, trustedKey: string, cache: string) {
  const key = createPublicKey(metadata(trustedKey))
  const raw = metadata(review)
  const sig = metadata(signature)
  if (key.asymmetricKeyType !== 'ed25519' || sig.length !== 64 || !verify(null, raw, key, sig)) {
    throw new Refusal('Invalid publisher signature')
  }
  const { bytes, sha256 } = manifest.parse(JSON.parse(raw.toString()))
  const dir = lstatSync(cache)
  if (!dir.isDirectory() || dir.uid !== process.getuid?.() || dir.mode & 0o077) throw new Refusal('Unsafe cache')
  const lock = join(cache, '.download.sqlite')
  fileSize(lock)
  const db = new DatabaseSync(lock)
  try {
    try {
      db.exec('PRAGMA trusted_schema=OFF; BEGIN EXCLUSIVE')
    } catch {
      throw new Refusal('Cache busy or unavailable')
    }
    return await copyPackage(source, join(cache, `${sha256}.dmg`), bytes, sha256)
  } finally {
    db.close()
  }
}

async function copyPackage(source: string, ready: string, bytes: number, sha256: string) {
  const part = `${ready}.part`
  const existing = fileSize(ready)
  if (existing !== undefined) {
    if (existing !== bytes || (await digest(ready)) !== sha256) throw new Refusal('Invalid cached package')
    return { ready, resumedAt: bytes }
  }
  const offset = fileSize(part)
  const resumedAt = offset ?? 0
  if (resumedAt < bytes) {
    const size = fileSize(source)
    if (size === undefined || size > bytes || source === part) throw new Refusal('Invalid source')
    if (size > resumedAt) {
      await pipeline(
        createReadStream(source, { start: resumedAt, end: size - 1 }),
        createWriteStream(part, { flags: offset === undefined ? 'wx' : 'a', mode: 0o600 }),
      )
    }
  }
  const copied = fileSize(part) ?? 0
  if (copied < bytes) throw new Refusal('Incomplete package; restore source and retry')
  if (copied !== bytes || (await digest(part)) !== sha256) {
    unlinkSync(part)
    throw new Refusal('Package integrity mismatch; discarded partial copy')
  }
  renameSync(part, ready)
  return { ready, resumedAt }
}

if (import.meta.main) {
  const [source, review, signature, key, cache, ...extra] = process.argv.slice(2)
  if (!source || !review || !signature || !key || !cache || extra.length) {
    console.error('Usage: runner-download.ts SOURCE MANIFEST SIGNATURE TRUSTED_PUBLIC_KEY PRIVATE_CACHE')
    process.exitCode = 2
  } else {
    try {
      console.log(JSON.stringify(await acquire(source, review, signature, key, cache)))
    } catch (error) {
      console.error(error instanceof Refusal ? error.message : 'Cannot read or validate offline update')
      process.exitCode = 1
    }
  }
}
