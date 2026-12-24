import { ClientError, type Bot } from '../../../../packages/sdk/index.ts'
import { errorText, useAction, useText } from '../ui.tsx'

export const states = {
  draft: ['草稿', 'Draft'],
  active: ['已启用', 'Active'],
  suspended: ['已暂停', 'Suspended'],
  archived: ['已归档', 'Archived'],
} satisfies Record<Bot['state'], [string, string]>

export const roles = {
  none: ['无权限', 'No access'],
  viewer: ['只读', 'Viewer'],
  member: ['成员', 'Member'],
} satisfies Record<string, [string, string]>

export const templates = [
  ['blank', '空白', 'Blank', '', ''],
  [
    'assistant',
    '通用助手',
    'General assistant',
    '整理请求，跟进待办并汇总进展。',
    'Organize requests, follow up on tasks and summarize progress.',
  ],
  [
    'product-manager',
    '产品经理',
    'Product manager',
    '梳理用户需求，定义优先级和验收标准。',
    'Clarify user needs, priorities and acceptance criteria.',
  ],
  [
    'project-manager',
    '项目经理',
    'Project manager',
    '协调里程碑、依赖关系和交付风险。',
    'Coordinate milestones, dependencies and delivery risks.',
  ],
  [
    'engineer',
    '软件工程师',
    'Software engineer',
    '实现功能，修复缺陷并补充测试。',
    'Implement features, fix defects and add tests.',
  ],
  [
    'reviewer',
    '代码评审',
    'Code reviewer',
    '检查代码变更，标出回归风险和测试缺口。',
    'Review code changes for regressions and missing tests.',
  ],
  [
    'tester',
    '测试',
    'Tester',
    '设计测试用例，复现缺陷并验证修复。',
    'Design tests, reproduce defects and verify fixes.',
  ],
  ['ops', '运维', 'Operations', '排查运行异常并记录恢复步骤。', 'Investigate incidents and document recovery steps.'],
  [
    'writer',
    '技术写作',
    'Technical writer',
    '编写使用指南，核对示例和接口说明。',
    'Write guides and verify examples and API references.',
  ],
  [
    'researcher',
    '调研',
    'Researcher',
    '对比方案，整理证据并注明来源。',
    'Compare options and summarize evidence with sources.',
  ],
] as const

const errors: Record<string, [string, string]> = {
  USERNAME_RESERVED: ['该用户名为系统保留。请换一个。', 'This username is reserved. Choose another.'],
  USERNAME_UNAVAILABLE: ['该用户名已被使用或仍在保护期内。', 'This username is in use or still protected.'],
  ACTIVE_MAINTAINER_REQUIRED: ['请保留至少一名有效的人类维护者。', 'Keep at least one active human maintainer.'],
  BOT_VERSION_CONFLICT: [
    '资料已更新。请关闭后重新打开，核对最新版本再修改。',
    'This profile changed. Reopen it and review the latest version before editing.',
  ],
  BOT_HAS_RESPONSIBILITIES: [
    '请先移交未完成的工作，再归档 Bot。',
    'Hand off outstanding work before archiving this Bot.',
  ],
}
export function useIdentityAction() {
  const t = useText()
  return useAction((error) => {
    const message = error instanceof ClientError && errors[error.code]
    return message ? `${t(...message)} · ${error.code}` : errorText(error)
  })
}
