import { mkdir, writeFile } from 'node:fs/promises'
import { fixture, human } from './fixture.ts'
import type { Actor, Issue, RecordItem } from '../packages/contracts/index.ts'
const { admin, owner, agent, workspace, project } = await fixture('北辰科技', 'ORB', '星轨协作平台')
const people = [owner.actor]
for (const name of ['陈舟', '周宁', '苏遥']) {
  const user = await human(name)
  people.push(await admin.post<Actor>('/members', { email: user.email, role: 'member' }))
}
const bots = await Promise.all([
  agent('Atlas', ['TypeScript', 'React']),
  agent('Nova', ['Playwright', 'QA']),
  agent('Echo', ['Design', 'Figma']),
  agent('Orion', ['PostgreSQL', 'API']),
])
people.push(...bots.map((b) => b.actor))
const record = (kind: string, data: Record<string, unknown>, issueId?: string) =>
  admin.post<RecordItem>('/records', { projectId: project.id, kind, data, issueId })
const sprint = await record('sprint', {
  name: 'Sprint 12 · 协作体验',
  goal: '打通从需求到交付的协作链路',
  status: 'active',
})
await record('team', { name: '产品工程', memberIds: people.map((p) => p.id) })
await record('doc', {
  title: '产品研发与发布流程',
  body: '## 发布之前\n\n由负责人与评审者共同确认范围，每项变更需要提供可重复的验证步骤。\n\n- 在隔离环境验证升级和回滚\n- 保留变更记录、影响范围及验收结果\n- 发布后跟踪关键路径的反馈',
})
const tasks: [string, string, string, string, number, string[]][] = [
  ['Backlog', '完善工作空间邀请流程', 'Story', 'Medium', 2, ['用户体验']],
  ['Backlog', '支持导出迭代复盘报告', 'Task', 'Low', -1, ['报表']],
  ['Backlog', '多语言日期格式适配', 'Improvement', 'Low', 6, ['国际化']],
  ['To Do', '拆分工作项详情编辑器', 'Task', 'High', 4, ['前端', '编辑器']],
  ['To Do', '设计跨项目依赖视图', 'Story', 'Medium', 3, ['设计']],
  ['To Do', '补充移动端手势测试', 'Task', 'Medium', 5, ['测试']],
  ['To Do', '梳理团队角色权限矩阵', 'Task', 'Low', -1, ['权限']],
  ['In Progress', '修复看板拖拽后排序异常', 'Bug', 'Urgent', 0, ['看板', '前端']],
  ['In Progress', '优化全文搜索索引', 'Improvement', 'High', 7, ['性能']],
  ['In Progress', '接入 Agent 运行状态推送', 'Story', 'Medium', 1, ['实时同步']],
  ['In Review', '新增命令面板快捷操作', 'Story', 'High', 4, ['快捷键']],
  ['In Review', '检查深色模式对比度', 'Task', 'Medium', 6, ['设计', '无障碍']],
  ['In Review', '修复附件预览加载失败', 'Bug', 'Medium', 1, ['附件']],
  ['Done', '上线工作项批量编辑', 'Story', 'High', 0, ['效率']],
  ['Done', '补齐鉴权接口回归测试', 'Task', 'Medium', 5, ['测试']],
  ['Done', '迁移历史项目标签', 'Task', 'Low', 2, ['数据迁移']],
]
for (const [status, title, type, priority, who, labels] of tasks) {
  const issue = await admin.post<Issue>('/issues', {
    projectId: project.id,
    title,
    status,
    type,
    priority,
    assigneeId: people[who]?.id ?? null,
    labels,
    sprintId: status === 'Backlog' ? null : sprint.id,
    description: title.includes('排序')
      ? '连续拖动卡片后刷新页面，部分工作项回到了原位置。\n\n## 复现步骤\n\n1. 将卡片移至另一列顶部\n2. 在同一列再次调整顺序\n3. 刷新看板并核对列表顺序'
      : '请在测试工作空间验证变更，并将结果同步到本工作项。',
    criteria: title.includes('排序') ? ['刷新后卡片顺序保持一致', '并发移动时不覆盖其他变更'] : [],
  })
  if (title.includes('排序')) {
    await bots[0]!.client.post('/records', {
      issueId: issue.id,
      kind: 'comment',
      data: { body: '已在窄屏和桌面布局复现，正在核对排序请求的版本号。' },
    })
    await record('comment', { body: '请同时检查跨列移动，保留回归用例。' }, issue.id)
  }
}
await mkdir('.local', { recursive: true })
await writeFile(
  process.env.DEMO_FILE ?? '.local/demo.json',
  JSON.stringify({
    email: owner.email,
    password: owner.password,
    workspace: workspace.id,
    project: project.id,
    token: admin.token,
    agent: bots[0]!.token,
    reviewer: owner.actor.id,
  }),
  { mode: 0o600 },
)
console.log(
  'Seeded isolated workspace:',
  workspace.name,
  project.key,
  tasks.length,
  'issues. Login credentials in',
  process.env.DEMO_FILE ?? '.local/demo.json',
)
