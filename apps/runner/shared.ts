import { lstat } from 'node:fs/promises'
import { z } from 'zod'

export const endpoint = z.strictObject({
  baseUrl: z.url().refine((v) => {
    const u = new URL(v)
    return (
      (u.protocol === 'https:' ||
        (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname))) &&
      u.origin === v.replace(/\/$/, '')
    )
  }),
  workspace: z.uuid(),
})

export async function privatePath(file: string, directory = false) {
  const stat = await lstat(file)
  if ((directory ? !stat.isDirectory() : !stat.isFile()) || stat.mode & 0o077 || stat.uid !== process.getuid?.())
    throw Error('UNSAFE_PERMISSIONS')
}

export async function bounded<T>(promise: Promise<T>) {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error('TIMEOUT')), 8000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
