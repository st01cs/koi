import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'
import { get } from 'node:https'
import { BlockList, isIP } from 'node:net'
import {
  apiTicket,
  ImportError,
  list,
  object,
  str,
  type Attachment,
  type Fields,
  type Options,
  type Source,
} from './model.ts'

const denied = new BlockList()
for (const range of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
  '168.63.129.16/32',
]) {
  const [addr, bits] = range.split('/')
  if (addr) denied.addSubnet(addr, Number(bits))
}
export function publicAddress(ip: string) {
  return isIP(ip) === 4 && !denied.check(ip)
}
export function baseUrl(input: string) {
  const u = URL.parse(input)
  if (
    u?.protocol !== 'https:' ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    !/^\/[A-Za-z0-9_./-]*$/.test(u.pathname) ||
    !u.hostname.includes('.') ||
    /(?:^|\.)(?:localhost|local|internal)\.?$/i.test(u.hostname) ||
    (isIP(u.hostname) && !publicAddress(u.hostname))
  ) {
    throw new ImportError('Use a public HTTPS Jira base URL without credentials or query parameters')
  }
  return u.href.replace(/\/+$/, '')
}
function secretKey() {
  const key = process.env.IMPORT_SECRET || process.env.BETTER_AUTH_SECRET
  if (!key || key.length < 32) throw new ImportError('Configure an import secret of at least 32 characters')
  return createHmac('sha256', key).update('jira/import/v1').digest()
}
export function seal(scope: string, token: string, email?: string) {
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', secretKey(), iv)
  cipher.setAAD(Buffer.from(scope))
  const auth = email ? `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}` : `Bearer ${token}`
  return Buffer.concat([iv, cipher.update(auth), cipher.final(), cipher.getAuthTag()]).toString('base64')
}
function authorization(scope: string, credential: string) {
  try {
    const data = Buffer.from(credential, 'base64'),
      cipher = createDecipheriv('aes-256-gcm', secretKey(), data.subarray(0, 12))
    cipher.setAAD(Buffer.from(scope))
    cipher.setAuthTag(data.subarray(-16))
    return Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]).toString()
  } catch {
    throw new ImportError('Re-enter Jira credentials')
  }
}
export type Reader = (path: string, file?: boolean) => Promise<Buffer>
export function reader(url: string, scope: string, credential: string): Reader {
  const base = baseUrl(url),
    auth = authorization(scope, credential)
  const signal = AbortSignal.timeout(6000)
  return (path, file = false) =>
    new Promise((resolve, reject) => {
      const bad = () => reject(new ImportError('Jira unavailable or network policy denied', 5))
      if (!/^\/(rest\/api\/[23]\/|secure\/attachment\/)/.test(path) || signal.aborted) return bad()
      const target = new URL(base + path)
      if (target.origin !== new URL(base).origin || !target.href.startsWith(base + '/')) return bad()
      get(
        target,
        {
          agent: false,
          signal,
          family: 4,
          rejectUnauthorized: true,
          lookup(host, _, done) {
            import('node:dns')
              .then(({ lookup }) =>
                lookup(host, { family: 4 }, (err, ip) => {
                  if (err || !publicAddress(ip)) done(new Error('Denied'), '', 4)
                  else done(null, ip, 4)
                }),
              )
              .catch(() => done(new Error('DNS unavailable'), '', 4))
          },
          headers: { Authorization: auth, Accept: file ? '*/*' : 'application/json' },
        },
        (response) => {
          const status = response.statusCode ?? 0
          if (status !== 200) {
            const wait =
              status === 429 || status >= 500
                ? Math.min(3600, Math.max(1, Number(response.headers['retry-after']) || 10))
                : 0
            reject(new ImportError(`Jira HTTP ${status}`, wait))
            response.destroy()
            return
          }
          const chunks: Buffer[] = []
          let bytes = 0
          response
            .on('data', (chunk: Buffer) => {
              bytes += chunk.length
              if (bytes > 20 * 1024 * 1024) {
                reject(new ImportError('Jira response exceeds 20 MiB'))
                response.destroy()
              } else chunks.push(chunk)
            })
            .on('end', () => resolve(Buffer.concat(chunks)))
            .on('error', bad)
            .on('aborted', bad)
        },
      ).on('error', bad)
    })
}
export async function attachment(read: Reader, source: Source, file: Attachment) {
  if (file.size !== null && file.size > 20 * 1024 * 1024) throw new ImportError('Attachment exceeds 20 MiB')
  const path =
    source === 'cloud'
      ? `/rest/api/3/attachment/content/${file.id}?redirect=false`
      : `/secure/attachment/${file.id}/${encodeURIComponent(file.name)}`
  const data = await read(path, true)
  if (file.size !== null && file.size !== data.length) throw new ImportError('Attachment size mismatch')
  return data
}
async function json(read: Reader, path: string) {
  const bytes = await read(path)
  try {
    return object(JSON.parse(bytes.toString()))
  } catch {
    throw new ImportError('Invalid Jira JSON')
  }
}
async function expand(read: Reader, root: string, item: Fields) {
  const warnings: string[] = []
  for (const [section, key] of [
    ['comment', 'comments'],
    ['worklog', 'worklogs'],
    ['changelog', 'histories'],
  ] as const) {
    const holder = section === 'changelog' ? item : object(item.fields),
      page = object(holder[section])
    if (Number(page.total) <= list(page[key]).length || !Number(page.total)) continue
    const values: unknown[] = []
    try {
      while (values.length < Number(page.total)) {
        const info = await json(
          read,
          `${root}/issue/${encodeURIComponent(str(item.key))}/${section}?startAt=${values.length}&maxResults=100`,
        )
        const more = list(info[key] ?? info.values)
        if (!more.length || values.length >= 10000 || (info.startAt != null && info.startAt !== values.length))
          throw new ImportError('Incomplete pagination')
        values.push(...more)
      }
      holder[section] = { [key]: values }
      if (section !== 'changelog') item.fields = holder
    } catch (e) {
      if (!(e instanceof ImportError) || e.retryAfter) throw e
      warnings.push(`${section}: ${e.message}, incomplete`)
    }
  }
  return warnings
}
export async function search(
  read: Reader,
  source: Source,
  projectKey: string,
  cursor: string | null,
  options: Options,
) {
  const cloud = source === 'cloud',
    root = cloud ? '/rest/api/3' : '/rest/api/2'
  const query = new URLSearchParams({
    jql: `project = "${projectKey}" ORDER BY key ASC`,
    maxResults: '25',
    fields: '*all',
    expand: 'names,changelog',
  })
  if (cursor) query.set(cloud ? 'nextPageToken' : 'startAt', cursor)
  const page = await json(read, `${root}/search${cloud ? '/jql' : ''}?${query}`)
  if (!Array.isArray(page.issues)) throw new ImportError('Missing Jira issues')
  const tickets = []
  for (const issue of page.issues) {
    const row = object(issue)
    const warnings = await expand(read, root, row)
    const t = apiTicket(row, object(page.names), options)
    t.warnings.push(...warnings)
    tickets.push(t)
  }
  const offset = Number(cursor) + tickets.length
  const next = cloud ? str(page.nextPageToken) : offset < Number(page.total) ? String(offset) : ''
  if ((next && next === cursor) || (!next && page.isLast === false) || (!cloud && !Number.isInteger(page.total)))
    throw new ImportError('Incomplete Jira pagination')
  return { tickets, next }
}
