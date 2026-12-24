import { z } from 'zod'
import type { AddOperation } from './index.ts'

const id = z.uuid()
const version = z.int().positive().max(2147483646)
const project = { projectId: id }
const content = z.string().trim().min(1).max(8192)
const expiry = z.iso.datetime({ offset: true }).nullable()
const kind = z.enum(['fact', 'experience', 'method', 'preference', 'relationship'])
const tag = z.string().trim().min(1).max(40)
export const remember = z.strictObject({
  ...project,
  content,
  kind,
  visibility: z.enum(['bot', 'private']),
  tags: z.array(tag).max(12).default([]),
  issueId: id.optional(),
  expiresAt: expiry.optional(),
})
export const search = z.strictObject({
  ...project,
  q: z.string().trim().max(160).optional(),
  kind: kind.optional(),
  tag: tag.optional(),
  actorId: id.optional(),
  issueId: id.optional(),
  since: z.iso.datetime({ offset: true }).optional(),
  view: z.enum(['active', 'all', 'review']).default('active'),
  offset: z.coerce.number().int().min(0).max(2147483647).optional(),
})
export const change = z.strictObject({
  ...project,
  version,
  action: z.enum([
    'confirm',
    'correct',
    'pin',
    'unpin',
    'dispute',
    'stale',
    'forget',
    'archive',
    'restore',
    'erase',
    'verify',
  ]),
  content: content.optional(),
  expiresAt: expiry.optional(),
  restoreVersion: version.optional(),
  issueId: id.optional(),
})
export const history = z.strictObject(project)
export const context = z.strictObject({
  ...project,
  issueId: id,
  agentId: id.optional(),
  budget: z.coerce.number().int().positive().max(65536).optional(),
})
export const propose = z.strictObject({
  ...project,
  memoryId: id,
  memoryVersion: version,
  tools: z.array(z.string().regex(/^[\w.:-]{1,60}$/)).max(12),
  skillId: id.optional(),
  baseVersion: version.optional(),
})
export const decision = z.strictObject({
  ...project,
  version,
  action: z.enum(['approve', 'reject', 'validate', 'install', 'disable', 'rollback']),
})
export type Ref = { id: string; version: number }
export type Manifest = { files: Ref[]; memories: Ref[]; skills: Ref[] }
export type Memory = Ref &
  Pick<z.infer<typeof remember>, 'projectId' | 'kind' | 'visibility' | 'tags' | 'content'> & {
    state: 'candidate' | 'active' | 'disputed' | 'stale' | 'forgotten' | 'archived'
    pinned: boolean
    actorId: string
    editorId: string
    issueId: string | null
    createdAt: string
    updatedAt: string
    expiresAt: string | null
    expired: boolean
    evidence: string[]
  }
export type Skill = Ref & {
  memoryId: string
  memoryVersion: number
  actorId: string
  reviewerId: string | null
  tools: string[]
  state: 'pending' | 'approved' | 'rejected' | 'validated' | 'enabled' | 'disabled'
  sourceValid: boolean
}
export type Library = { items: Memory[]; skills: Skill[]; more: boolean }

export function registerMemory(add: AddOperation) {
  const bot = { botId: id }
  const root = '/bots/:botId/memory'
  const skills = '/bots/:botId/skills'
  add('memory list', 'Search project memory / 检索项目记忆', 'GET', root, { ...bot, ...search.shape }, 'extended')
  add('memory add', 'Submit a candidate / 提交记忆候选', 'POST', root, { ...bot, ...remember.shape }, 'extended')
  add(
    'memory change',
    'Review, correct, verify or erase a memory / 评审、纠错、验证或删除记忆',
    'PATCH',
    root + '/:memoryId',
    { ...bot, memoryId: id, ...change.shape },
    'extended',
  )
  add(
    'memory history',
    'Inspect versions and references / 查看版本与引用',
    'GET',
    root + '/:memoryId/history',
    { ...bot, memoryId: id, ...project },
    'extended',
  )
  add(
    'memory context',
    'Preview authorized references / 预览授权清单',
    'GET',
    root + '/context',
    { ...bot, ...context.shape },
    'extended',
  )
  add(
    'memory organize',
    'Find duplicates and review candidates / 识别重复和待复核记忆',
    'GET',
    root + '/organize',
    { ...bot, ...project },
    'extended',
  )
  add(
    'skill propose',
    'Propose a verified method / 提议经验证的方法',
    'POST',
    skills,
    { ...bot, ...propose.shape },
    'extended',
  )
  add(
    'skill change',
    'Review, validate, install, disable or roll back / 审批、验证、安装、禁用或回滚技能',
    'PATCH',
    skills + '/:skillId',
    { ...bot, skillId: id, ...decision.shape },
    'extended',
  )
}
