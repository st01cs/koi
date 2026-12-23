import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
const root = () => process.env.FILE_ROOT ?? '.local/files'
let client: S3Client | undefined
function remote() {
  client ??= new S3Client({
    region: process.env.AWS_REGION ?? 'us-east-1',
    ...(process.env.S3_ENDPOINT ? { endpoint: process.env.S3_ENDPOINT, forcePathStyle: true } : {}),
  })
  return client
}
export async function put(workspace: string, object: string, bytes: Buffer) {
  const Bucket = process.env.S3_BUCKET
  if (Bucket) {
    await remote().send(
      new PutObjectCommand({
        Bucket,
        Key: `${workspace}/${object}`,
        Body: bytes,
        ContentType: 'application/octet-stream',
      }),
    )
    return
  }
  const dir = join(root(), workspace)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await writeFile(join(dir, object), bytes, { flag: 'wx', mode: 0o600 })
}
export async function read(workspace: string, object: string) {
  const Bucket = process.env.S3_BUCKET
  if (!Bucket) return readFile(join(root(), workspace, object))
  const result = await remote().send(new GetObjectCommand({ Bucket, Key: `${workspace}/${object}` }))
  if (!result.Body || Number(result.ContentLength) > 20971520) throw Error('INVALID_FILE')
  return Buffer.from(await result.Body.transformToByteArray())
}
