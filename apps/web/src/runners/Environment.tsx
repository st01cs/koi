import type { Project } from '../../../../packages/sdk/index.ts'
import { useText } from '../ui.tsx'
import type { Agent, GrantRequest, Runner } from './model.ts'
import { type Choice, mapping, projectScopeOf, scopeVisible } from './scope.ts'

type Options = {
  project: Project | undefined
  projects: Project[]
  workspace: string | undefined
  d: Runner
  choice: Choice
}

export function canMap({ choice, projects, workspace, d }: Options) {
  if (!scopeVisible(mapping(choice).projectScope, projects, workspace)) return false
  if (choice.intent !== 'code') return !!d.report?.modes.includes('scratch')
  return (
    !!d.report?.repositories?.includes(choice.repository) &&
    d.report.modes.includes(choice.mode) &&
    (choice.mode !== 'checkout' || choice.directWrite)
  )
}

export function Environment({
  project,
  projects,
  workspace,
  d,
  choice,
  change,
}: Options & { change: (choice: Choice) => void }) {
  const t = useText()
  const repos = d.report?.repositories ?? []
  const selected = choice.intent === 'scratch' && choice.scope.type === 'selected' ? choice.scope.projectIds : []
  const visible = scopeVisible(mapping(choice).projectScope, projects, workspace)
  const select = (projectIds: string[]) => change({ intent: 'scratch', scope: { type: 'selected', projectIds } })
  const intents = {
    chat: t('仅聊天', 'Chat only'),
    scratch: t('工作项', 'Work on issues'),
    code: t('写代码', 'Write code'),
  }
  return (
    <div className="w-stack">
      <fieldset className="r-intent">
        <legend>{t('希望 Agent 做什么？', 'What should this Agent do?')}</legend>
        <div>
          {(['chat', 'scratch', 'code'] as const).map((intent) => (
            <label className="w-row" key={intent}>
              <input
                type="radio"
                name="intent"
                value={intent}
                data-testid={`agent-intent-${intent}`}
                checked={choice.intent === intent}
                onChange={() => {
                  if (intent === 'chat') change({ intent })
                  else if (intent === 'scratch') select(project ? [project.id] : [])
                  else
                    change({
                      intent,
                      projectId: project?.id ?? '',
                      repository: '',
                      mode: 'worktree',
                      directWrite: false,
                    })
                }}
              />
              <span>{intents[intent]}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {choice.intent === 'chat' && (
        <small>{t('不处理项目工作项，不访问仓库。', 'No project work or repository access.')}</small>
      )}
      {choice.intent === 'scratch' && (
        <div className="w-stack">
          <small>
            {t(
              '在隔离临时目录中处理工作项，不访问仓库。',
              'Work in an isolated scratch folder without repository access.',
            )}
          </small>
          <label className="w-row">
            <input
              type="radio"
              name="scope"
              data-testid="agent-scope-selected"
              checked={choice.scope.type === 'selected'}
              onChange={() => select(project ? [project.id] : [])}
            />
            {t('指定项目（可多选）', 'Selected projects')}
          </label>
          {choice.scope.type === 'selected' && (
            <div className="r-projects">
              {projects.map((p) => (
                <label key={p.id} className="w-row">
                  <input
                    type="checkbox"
                    data-testid={`agent-project-${p.id}`}
                    checked={selected.includes(p.id)}
                    disabled={selected.length >= 100 && !selected.includes(p.id)}
                    onChange={(e) =>
                      select(e.target.checked ? [...selected, p.id] : selected.filter((id) => id !== p.id))
                    }
                  />
                  <span>
                    {p.key} · {p.name}
                    {project?.id === p.id && t('（当前）', ' (current)')}
                  </span>
                </label>
              ))}
              {!selected.length && <small>{t('请至少选择一个项目。', 'Select at least one project.')}</small>}
              {selected.length >= 100 && <small>{t('最多选择 100 个项目。', 'Select up to 100 projects.')}</small>}
              {!!selected.length && !visible && (
                <p role="alert">
                  {t('部分项目不可见。请核对范围。', 'Some projects are unavailable. Review the scope.')}{' '}
                  <button
                    type="button"
                    className="w-btn"
                    onClick={() => select(selected.filter((id) => projects.some((p) => p.id === id)))}
                  >
                    {t('移除不可见项目', 'Remove unavailable projects')}
                  </button>
                </p>
              )}
            </div>
          )}
          <label className="w-row">
            <input
              type="radio"
              name="scope"
              data-testid="agent-scope-workspace"
              disabled={!workspace}
              checked={choice.scope.type === 'workspace' && visible}
              onChange={() =>
                workspace && change({ intent: 'scratch', scope: { type: 'workspace', workspaceId: workspace } })
              }
            />
            {t('本空间全部项目，包括未来新建的项目', 'All projects in this workspace, including future projects')}
          </label>
          {choice.scope.type === 'workspace' && !visible && (
            <p role="alert">{t('空间不匹配，请重新选择。', 'Workspace mismatch. Choose a scope again.')}</p>
          )}
        </div>
      )}
      {choice.intent === 'code' && (
        <>
          <div className="r-fields">
            <label>
              {t('目标项目', 'Target project')}
              <select
                data-testid="agent-code-project"
                required
                value={choice.projectId}
                onChange={(e) => change({ ...choice, projectId: e.target.value, directWrite: false })}
              >
                <option value="">{t('选择一个项目', 'Select one project')}</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.key} · {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('仓库', 'Repository')}
              <select
                name="repository"
                data-testid="agent-repository"
                required
                value={choice.repository}
                onChange={(e) =>
                  change({ ...choice, repository: e.target.value, mode: 'worktree', directWrite: false })
                }
              >
                <option value="">{t('选择已登记的仓库', 'Select a registered repository')}</option>
                {repos.map((repo) => (
                  <option key={repo} value={repo}>
                    {repo}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('文件范围', 'File scope')}
              <select
                name="mode"
                data-testid="agent-mode"
                value={choice.mode}
                onChange={(e) =>
                  change({
                    ...choice,
                    mode: e.target.value === 'checkout' ? 'checkout' : 'worktree',
                    directWrite: false,
                  })
                }
              >
                <option value="worktree" disabled={!d.report?.modes.includes('worktree')}>
                  {t('隔离工作树', 'Isolated worktree')}
                </option>
                {d.report?.modes.includes('checkout') && (
                  <option value="checkout">{t('直接写入原目录', 'Write to original checkout')}</option>
                )}
              </select>
            </label>
          </div>
          {(!repos.length || (choice.repository && !repos.includes(choice.repository))) && (
            <small>
              {t(
                '请设备所有者先在 Runner 登记仓库，然后刷新。',
                'Ask the owner to register a repository on the Runner, then refresh.',
              )}
            </small>
          )}
          {!d.report?.modes.includes(choice.mode) && (
            <small>{t('Runner 不支持该文件范围。', 'Runner does not support this file scope.')}</small>
          )}
          {choice.mode === 'checkout' && (
            <label className="w-row">
              <input
                type="checkbox"
                required
                name="directWrite"
                data-testid="agent-direct-write"
                checked={choice.directWrite}
                onChange={(e) => change({ ...choice, directWrite: e.target.checked })}
              />
              {t(
                '我另行授权直接修改此目录中的文件。',
                'I separately authorize direct edits to files in this checkout.',
              )}
            </label>
          )}
        </>
      )}
      {choice.intent !== 'code' && !d.report?.modes.includes('scratch') && (
        <small>{t('Runner 不支持隔离临时目录。', 'Runner does not support scratch folders.')}</small>
      )}
    </div>
  )
}

export function ScopeSummary({
  source,
  projects,
  testId = 'agent-scope-summary',
}: {
  source: GrantRequest['scope'] | Agent
  projects: Project[]
  testId?: string
}) {
  const t = useText()
  const scope = projectScopeOf(source)
  const label =
    scope.type === 'workspace'
      ? t('本空间全部项目，包括未来新建的项目', 'All projects in this workspace, including future projects')
      : scope.type === 'none'
        ? t('仅聊天 · 无项目', 'Chat only · No project')
        : scope.projectIds
            .map((id) => {
              if (!id) return t('未选择项目', 'No project selected')
              const p = projects.find((p) => p.id === id)
              return p ? `${p.key} · ${p.name}` : t('项目不可见', 'Project unavailable')
            })
            .join(' / ') || t('未选择项目', 'No project selected')
  return (
    <div data-testid={testId}>
      {label} ·{' '}
      {source.repository || source.mode === 'worktree' || source.mode === 'checkout' ? (
        <>
          {source.repository || t('未选择仓库', 'No repository selected')} ·{' '}
          {source.mode === 'checkout' || ('directWrite' in source && source.directWrite)
            ? t('直接写入原目录', 'Direct checkout writes')
            : t('隔离工作树', 'Isolated worktree')}
        </>
      ) : (
        t('隔离临时目录 · 无仓库', 'Scratch folder · No repository')
      )}
      <small>
        {source.background
          ? `${t('后台上限', 'Background limit')} ${source.dailyRuns ?? 20} ${t('次/天', 'runs/day')}`
          : t('不允许后台调用', 'No background access')}
      </small>
    </div>
  )
}
