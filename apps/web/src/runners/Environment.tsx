import { useState } from 'react'
import type { Project } from '../../../../packages/sdk/index.ts'
import { useText } from '../ui.tsx'
import type { Runner } from './model.ts'

export function Environment({
  project,
  d,
  repository,
  request = false,
  initialMode,
}: {
  project: Project | undefined
  d: Runner
  repository?: string | null | undefined
  request?: boolean
  initialMode?: string | undefined
}) {
  const t = useText()
  const [alias, setAlias] = useState(repository ?? '')
  const [mode, setMode] = useState(initialMode === 'checkout' ? 'checkout' : 'worktree')
  const repos = d.report?.repositories ?? []
  return (
    <div className="w-stack">
      <div className="r-fields">
        <label>
          {t('工作环境', 'Environment')}
          <select
            name="repository"
            data-testid="agent-repository"
            value={alias}
            onChange={(e) => {
              setAlias(e.target.value)
              setMode('worktree')
            }}
          >
            <option value="">
              {request
                ? t('隔离临时目录 · 无项目', 'Isolated scratch · no project')
                : t('隔离临时目录 · 无仓库', 'Isolated scratch · no repository')}
            </option>
            {request && project && (
              <option value="@project">
                {project.key} / {t('隔离临时目录 · 无仓库', 'Isolated scratch · no repository')}
              </option>
            )}
            {project &&
              repos.map((repo) => (
                <option key={repo} value={repo}>
                  {project.key} / {repo}
                </option>
              ))}
          </select>
        </label>
        {project && alias && alias !== '@project' && (
          <label>
            {t('文件范围', 'File scope')}
            <select name="mode" value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="worktree">{t('隔离工作树', 'Isolated worktree')}</option>
              {d.report?.modes.includes('checkout') && (
                <option value="checkout">{t('直接写入原目录', 'Write to original checkout')}</option>
              )}
            </select>
          </label>
        )}
      </div>
      {alias && mode === 'checkout' && (
        <label className="w-row">
          <input type="checkbox" required name="directWrite" />
          {t('我另行授权直接修改此目录中的文件。', 'I separately authorize direct edits to files in this checkout.')}
        </label>
      )}
      {(!project || !repos.length) && (
        <small>
          {t(
            '如需编写代码，请先选择项目，并在 Runner 上授权仓库。',
            'For coding, select a project and approve a repository on the Runner.',
          )}
        </small>
      )}
    </div>
  )
}
export function mapping(form: FormData, project: Project | undefined) {
  const repository = String(form.get('repository') ?? '')
  if (!repository || !project) return { mode: 'scratch' as const }
  if (repository === '@project') return { mode: 'scratch' as const, projectId: project.id }
  const directWrite = form.has('directWrite')
  return {
    repository,
    projectId: project.id,
    mode: directWrite ? ('checkout' as const) : ('worktree' as const),
    directWrite,
  }
}
