import { z } from 'zod'
import type { AddOperation } from './index.ts'

export const homePath = z.string().min(1).max(240)
const baseVersion = z.int().min(0).max(2147483646)
const reason = z.string().trim().min(1).max(240)
const change = z.strictObject({ path: homePath, baseVersion, content: z.string().max(65536).nullable() })
export const homePush = z.strictObject({ changes: z.array(change).min(1).max(64), reason })
export const homeReview = z.strictObject({ proposalId: z.uuid(), decision: z.enum(['approve', 'reject']) })
export const homeRestore = z.strictObject({
  path: homePath,
  baseVersion,
  version: z.int().positive().max(2147483647),
  reason,
})
export type HomeChange = z.infer<typeof change>
export type Proposal = z.infer<typeof homePush> & {
  id: string
  actorId: string
  createdAt: string
  source: 'edit' | 'restore'
}
export type HomeFile = {
  path: string
  version: number
  content: string | null
  digest: string | null
  actorId: string | null
  createdAt: string
  reason: string
  source: 'initial' | 'edit' | 'restore' | 'clone'
  proposalId: string | null
  reviewerId: string | null
}
export type Home = { items: HomeFile[]; proposals: Proposal[] }
export type HomeResult =
  | { status: 'pending'; proposalId: string }
  | { status: 'applied'; versions: Pick<HomeFile, 'path' | 'version'>[] }
  | { status: 'rejected' }

export function registerHome(add: AddOperation) {
  const bot = { botId: z.uuid() }
  const root = '/bots/:botId/home'
  add(
    'home pull',
    'Pull authorized files and pending proposals / 拉取授权文件和待审批修改',
    'GET',
    root,
    bot,
    'extended',
  )
  add('home status', 'Read file versions and digests / 查看版本和摘要', 'GET', root + '/status', bot, 'extended')
  add(
    'home history',
    'Read file history / 查看文件历史',
    'GET',
    root + '/history',
    { ...bot, path: homePath },
    'extended',
  )
  add(
    'home diff',
    'Compare changes with effective versions / 比较变更与生效版本',
    'POST',
    root + '/diff',
    { ...bot, ...homePush.shape },
    'extended',
  )
  add(
    'home push',
    'Submit a versioned change set / 提交文件变更集',
    'POST',
    root + '/push',
    { ...bot, ...homePush.shape },
    'extended',
  )
  add(
    'home review',
    'Approve or reject a proposal / 审批文件变更',
    'POST',
    root + '/review',
    { ...bot, ...homeReview.shape },
    'extended',
  )
  add(
    'home restore',
    'Restore as a new version / 恢复为新版本',
    'POST',
    root + '/restore',
    { ...bot, ...homeRestore.shape },
    'extended',
  )
}

export const directives = ['SOUL.md', 'AGENTS.md', 'CLAUDE.md', 'IDENTITY.md', 'TOOLS.md', 'HEARTBEAT.md']
// All Runner filenames are flat and closed. Only koi maps a scoped Home path to INSTRUCTIONS.md.
export const runnerFiles = [...directives, 'Memory.md', 'INSTRUCTIONS.md']
export const instructions = (agentId: string) => `agents/${z.uuid().parse(agentId)}/INSTRUCTIONS.md`
export function runnerPaths(agentId: string, engine: string) {
  return [...directives.filter((p) => p !== 'CLAUDE.md' || engine === 'claude'), 'Memory.md', instructions(agentId)]
}
export function homeAccess(path: string, admin: boolean) {
  const agent = /^agents\/([0-9a-f-]{36})\/INSTRUCTIONS\.md$/.exec(path)
  if (admin && agent && z.uuid().safeParse(agent[1]).success) return 'approval'
  if (directives.includes(path)) return 'approval'
  if (path === 'Memory.md') return 'index'
  const match =
    /^knowledge\/(shared|private)\/(?:[\p{L}\p{N}_-][\p{L}\p{N}_ -]*\/)*[\p{L}\p{N}_-][\p{L}\p{N}_. -]*\.md$/u.exec(
      path,
    )
  if (match && (match[1] === 'shared' || admin) && path.normalize('NFC') === path) return 'edit'
  return 'denied'
}

const secretPatterns = [
  /-----BEGIN [\w ]*PRIVATE KEY-----/i,
  /\bbearer\s+\S+/i,
  /(?:password|passwd|secret|token|api[_ -]?key|authorization|credential|密码|密钥)["']?\s*[:=]\s*\S/i,
  /\b(?:sk-[\w-]{12,}|gh[pousr]_\w{12,}|AKIA[A-Z\d]{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+)/i,
  /:\/\/[^/:\s]*:[^/\s]+@/,
  // koi issues 32-byte base64url tokens, including tokens without a Bearer prefix.
  /(?:^|[^\w-])[\w-]{43}(?![\w-])/,
]

export function unsafeHomeText(text: string) {
  return text.includes('\0') || !text.isWellFormed() || secretPatterns.some((pattern) => pattern.test(text))
}
