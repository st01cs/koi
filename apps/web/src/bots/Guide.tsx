import { Bot as BotIcon, FolderKanban } from 'lucide-react'
import { useState } from 'react'
import type { Bot, Project } from '../../../../packages/sdk/index.ts'
import { type Scope, useText } from '../ui.tsx'

export type GuideProps = Pick<Scope, 'actor' | 'client' | 'go'> & {
  projects: Project[]
  bots: Bot[]
  newProject: () => void
}
type Path = 'project' | 'bot'

export function Guide({ actor, client, go, projects, bots, newProject }: GuideProps) {
  const t = useText()
  const admin = ['admin', 'owner'].includes(actor.role)
  const [path, show] = useState<Path>()
  const [selected, select] = useState('')
  const options = bots.filter((b) => b.kind === 'ordinary' && b.state !== 'archived')
  const bot = options.find((b) => b.id === selected) ?? options[0]
  const canManage = bot && (admin || bot.maintainerIds.includes(actor.id))
  const profile = (botTab: string) => () => go({ view: 'bots', bot: bot?.id ?? '', botTab })
  const steps = {
    project: [
      { label: t('创建项目或导入 Jira', 'Create a project or import Jira'), open: admin ? newProject : undefined },
      {
        label: t('邀请成员', 'Invite people'),
        open: admin && projects.length ? () => go({ view: 'settings' }) : undefined,
      },
      {
        label: t('在看板管理工作项', 'Manage issues on the board'),
        open: projects.length ? () => go({ view: 'board' }) : undefined,
      },
    ],
    bot: [
      {
        label: t('选择模板，创建 Bot', 'Choose a template and create a Bot'),
        open: admin ? () => go({ view: 'bots', bot: '', botTab: 'new' }) : undefined,
      },
      {
        label: t('连接 Runner 并检查本机引擎', 'Connect a Runner and check the local engine'),
        open: canManage ? profile('routing') : undefined,
      },
      {
        label: t('添加 Agent 并预览路由', 'Add an Agent and preview routing'),
        open: canManage ? profile('routing') : undefined,
      },
      { label: t('检查并启用 Bot', 'Review and enable the Bot'), open: bot && admin ? profile('overview') : undefined },
      {
        label: t('发送第一条消息', 'Send a first message'),
        open: bot?.state === 'active' ? profile('chat') : undefined,
      },
      {
        label: t('指派工作', 'Assign work'),
        open: bot?.state === 'active' && projects.length && actor.role !== 'viewer' ? profile('overview') : undefined,
      },
      { label: t('查看执行与交付', 'Inspect runs and delivery'), open: bot ? profile('delivery') : undefined },
    ],
  }
  const storageKey = (id: Path) => `koi.guide.${client.workspace}.${actor.id}.${id}`
  const [index, setIndex] = useState(0)
  function resume(id: Path) {
    const saved = Number(localStorage.getItem(storageKey(id)))
    if (id === 'bot') select(localStorage.getItem(`${storageKey(id)}.target`) ?? '')
    setIndex(steps[id][saved] ? saved : 0)
    show(id)
  }
  function save(next: number) {
    if (!path) return
    const done = next === steps[path].length
    localStorage.setItem(storageKey(path), String(done ? 0 : next))
    if (done) show(undefined)
    else setIndex(next)
  }
  const step = path && steps[path][index]
  return (
    <section className="w-stack e-guide" data-testid="onboarding">
      <div className="w-row wrap">
        <strong className="w-grow">{t('上手指南', 'Getting started')}</strong>
        <button
          type="button"
          className="w-btn"
          aria-pressed={path === 'project'}
          data-testid="guide-project"
          onClick={() => resume('project')}
        >
          <FolderKanban size={15} />
          {t('项目管理', 'Projects')}
        </button>
        <button
          type="button"
          className="w-btn"
          aria-pressed={path === 'bot'}
          data-testid="guide-bot"
          onClick={() => resume('bot')}
        >
          <BotIcon size={15} />
          {t('Bot 协作', 'Bots')}
        </button>
      </div>
      {path && step && (
        <>
          <div className="w-row wrap">
            <span data-testid="guide-step">
              {index + 1} / {steps[path].length} · {step.label}
            </span>
            {path === 'bot' && index > 0 && options.length > 0 && (
              <select
                aria-label="Bot"
                data-testid="guide-target"
                value={bot?.id}
                onChange={(e) => {
                  select(e.target.value)
                  localStorage.setItem(`${storageKey('bot')}.target`, e.target.value)
                }}
              >
                {options.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} · @{b.username}
                  </option>
                ))}
              </select>
            )}
          </div>
          {!step.open && (
            <p className="w-small">
              {t(
                '请先完成前置步骤或联系管理员。也可跳过此步。',
                'Complete the prerequisites, ask an admin, or skip this step.',
              )}
            </p>
          )}
          <div className="w-row wrap">
            <button
              type="button"
              className="w-btn primary"
              disabled={!step.open}
              data-testid="guide-open"
              onClick={step.open}
            >
              {t('前往', 'Open')}
            </button>
            <button type="button" className="w-btn" disabled={!index} onClick={() => save(index - 1)}>
              {t('上一步', 'Back')}
            </button>
            <button type="button" className="w-btn" data-testid="guide-next" onClick={() => save(index + 1)}>
              {index + 1 === steps[path].length ? t('结束引导', 'Finish guide') : t('下一步', 'Next')}
            </button>
            <button type="button" className="w-btn flat" data-testid="guide-skip" onClick={() => show(undefined)}>
              {t('保存并跳过', 'Save and skip')}
            </button>
          </div>
        </>
      )}
    </section>
  )
}
