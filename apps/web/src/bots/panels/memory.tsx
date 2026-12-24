import { idempotencyKey } from '../../idempotency.ts'
import { useQuery } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import type { Library, Manifest, Memory, Ref, Skill } from '../../../../../packages/operations/memory.ts'
import type { Issue, Page } from '../../../../../packages/sdk/index.ts'
import { Notice, useAction, useGet } from '../../ui.tsx'
import type { BotPanel, BotPanelProps } from '../panel.ts'

function MemoryPanel(props: BotPanelProps) {
  const { client, project, bot, actor, admin, t } = props
  if (!project) return <p>{t('请先选择项目', 'Select a project first.')}</p>
  if (!admin && actor.id !== bot.id)
    return (
      <p>{t('仅空间管理员和 Bot 自身可查看。', 'Only workspace admins and the Bot can view this project memory.')}</p>
    )
  return (
    <ProjectMemory key={`${client.workspace}:${actor.id}:${project.id}:${bot.id}`} {...props} projectId={project.id} />
  )
}

type History = {
  items: (Pick<Memory, 'version' | 'editorId' | 'content' | 'updatedAt'> & { action: string })[]
  runs: { id: string }[]
}
type Suggestion = Ref & { duplicate: boolean; expired: boolean; review: boolean; skillCandidate: boolean }
function ProjectMemory({
  client,
  projectId,
  bot,
  project,
  t,
  actor,
  admin,
  notify,
}: BotPanelProps & { projectId: string }) {
  const base = `/bots/${bot.id}`
  const root = base + '/memory'
  const [q, setQ] = useState('')
  const [view, setView] = useState('all')
  const [offset, page] = useState(0)
  const [issueId, setIssue] = useState('')
  const [historyId, show] = useState('')
  const [suggestions, organize] = useState<Suggestion[]>([])
  const [snapshot, preview] = useState<Manifest>()
  const action = useAction()
  const retry = useRef<{ input: string; key: string } | null>(null)
  const params = `?projectId=${projectId}`
  const path = `${root}${params}&q=${encodeURIComponent(q)}&view=${view}&offset=${offset}`
  const scoped = [client.workspace, actor.id, root, projectId]
  const list = useQuery({
    queryKey: [...scoped, path],
    queryFn: () => client.v2<Library>('GET', path),
    retry: false,
    gcTime: 0,
  })
  const issues = useGet<Page<Issue>>(client, `/issues${params}&assigneeId=${bot.id}`)
  const history = useQuery({
    queryKey: [...scoped, historyId],
    enabled: !!historyId && list.isSuccess,
    queryFn: () => client.v2<History>('GET', `${root}/${historyId}/history${params}`),
    retry: false,
    gcTime: 0,
  })
  const write = bot.state !== 'archived'
  const send = (method: string, path: string, body: object, form?: HTMLFormElement) =>
    action.run(async () => {
      const input = JSON.stringify([method, path, body])
      if (retry.current?.input !== input) retry.current = { input, key: idempotencyKey() }
      await client.v2(method, path, { projectId, ...body }, retry.current.key)
      retry.current = null
      show('')
      preview(undefined)
      organize([])
      form?.reset()
      await list.refetch()
      notify(t('已保存', 'Saved'))
    })
  function edit(m: Memory, action: string, extra: object = {}) {
    if (
      action === 'erase' &&
      !window.confirm(
        t(
          '彻底删除原文、历史和关联技能？此操作不可撤销。',
          'Permanently erase the memory, its history and linked skills?',
        ),
      )
    )
      return
    if (
      action === 'forget' &&
      !window.confirm(t('停止使用此记忆？之后不能恢复。', 'Stop using this memory? It cannot be restored.'))
    )
      return
    return send('PATCH', `${root}/${m.id}`, { action, version: m.version, ...extra })
  }
  const commands: Record<Skill['state'], string[]> = {
    pending: ['approve', 'reject'],
    approved: ['validate'],
    validated: ['install'],
    enabled: ['disable'],
    disabled: ['rollback'],
    rejected: [],
  }
  const names: Record<string, string> = {
    approve: t('批准', 'Approve'),
    reject: t('拒绝', 'Reject'),
    validate: t('验证', 'Validate'),
    install: t('安装', 'Install'),
    disable: t('禁用', 'Disable'),
    rollback: t('回滚到此版本', 'Roll back to this version'),
  }
  if (list.isError) return <Notice error={list.error} retry={() => list.refetch()} />
  return (
    <div className="w-stack" style={{ overflowWrap: 'anywhere' }}>
      <strong>
        {project?.name} ·{' '}
        {t('记忆仅适用于本项目，不会授予权限。', 'Memory applies only to this project and grants no permissions.')}
      </strong>
      <div className="w-row wrap">
        <select
          data-testid="memory-issue"
          value={issueId}
          onChange={(e) => {
            setIssue(e.target.value)
            preview(undefined)
          }}
          aria-label={t('关联工作项', 'Source issue')}
        >
          <option value="">{t('选择关联工作项', 'Select a source issue')}</option>
          {issues.data?.items.map((i) => (
            <option key={i.id} value={i.id}>
              {i.key} · {i.title.slice(0, 44)}
            </option>
          ))}
        </select>
        <button
          className="w-btn"
          type="button"
          data-testid="memory-context"
          disabled={!issueId || action.busy}
          onClick={() =>
            action.run(async () =>
              preview(await client.v2<Manifest>('GET', `${root}/context${params}&issueId=${issueId}`)),
            )
          }
        >
          {t('预览清单', 'Preview manifest')}
        </button>
        <button
          className="w-btn"
          type="button"
          disabled={action.busy}
          data-testid="memory-organize"
          onClick={() =>
            action.run(async () =>
              organize((await client.v2<{ items: Suggestion[] }>('GET', `${root}/organize${params}`)).items),
            )
          }
        >
          {t('查重与整理', 'Find duplicates and review')}
        </button>
      </div>
      {snapshot && (
        <div>
          {[...snapshot.files, ...snapshot.memories, ...snapshot.skills].map((r) => (
            <div key={r.id}>
              {r.id} · v{r.version}
            </div>
          ))}
        </div>
      )}
      <Notice error={action.error} />
      <fieldset disabled={!write || action.busy} className="w-stack" style={{ border: 0, padding: 0, minWidth: 0 }}>
        <form
          className="w-stack"
          onSubmit={(e) => {
            e.preventDefault()
            const form = e.currentTarget
            const f = new FormData(form)
            const expires = f.get('expires')
            void send(
              'POST',
              root,
              {
                kind: f.get('kind'),
                visibility: f.get('visibility'),
                content: f.get('content'),
                issueId: issueId || undefined,
                expiresAt: expires ? new Date(String(expires)).toISOString() : null,
                tags: String(f.get('tags'))
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean),
              },
              form,
            )
          }}
        >
          <textarea
            name="content"
            required
            maxLength={8192}
            data-testid="memory-content"
            placeholder={t(
              '只记提炼后的事实或方法，不要输入秘密、原始对话或私有推理。',
              'Enter a fact or method. No secrets, transcripts or private reasoning.',
            )}
          />
          <div className="w-row wrap">
            <select name="kind" data-testid="memory-kind" aria-label={t('类型', 'Kind')}>
              {Object.entries({
                fact: t('事实', 'Fact'),
                experience: t('经历', 'Experience'),
                method: t('方法', 'Method'),
                preference: t('偏好', 'Preference'),
                relationship: t('关系', 'Relationship'),
              }).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <select name="visibility" data-testid="memory-visibility" aria-label={t('可见范围', 'Visibility')}>
              <option value="bot">{t('Bot 与管理员', 'Bot and admins')}</option>
              {admin && <option value="private">{t('仅自己', 'Only me')}</option>}
            </select>
            <input name="tags" placeholder={t('标签，以逗号分隔', 'Comma-separated tags')} />
            <label>
              {t('到期', 'Expires')} <input type="datetime-local" name="expires" />
            </label>
            <button className="w-btn primary" type="submit" data-testid="memory-add">
              {t('提交候选', 'Submit candidate')}
            </button>
          </div>
        </form>
      </fieldset>
      <div className="w-row wrap">
        <input
          className="w-grow"
          data-testid="memory-search"
          type="search"
          placeholder={t('搜索中英文关键词', 'Search by keyword')}
          value={q}
          onChange={(e) => {
            setQ(e.target.value)
            page(0)
          }}
        />
        <select
          value={view}
          aria-label={t('筛选', 'Filter')}
          onChange={(e) => {
            setView(e.target.value)
            page(0)
          }}
        >
          <option value="all">{t('全部记录', 'All records')}</option>
          <option value="active">{t('生效', 'Active')}</option>
          <option value="review">{t('待复核', 'Review')}</option>
        </select>
        {offset > 0 && (
          <button type="button" className="w-btn" onClick={() => page(offset - 50)}>
            {t('上一页', 'Previous')}
          </button>
        )}
        {list.data?.more && (
          <button type="button" className="w-btn" onClick={() => page(offset + 50)}>
            {t('下一页', 'Next')}
          </button>
        )}
      </div>
      {list.data?.items.map((m) => {
        const hint = suggestions.find((s) => s.id === m.id && s.version === m.version)
        const active = m.state === 'active' && !m.expired
        const editable = admin || (actor.id === m.actorId && m.state === 'candidate')
        const command = (name: string, text: string, extra?: object) => (
          <button
            type="button"
            className="w-btn"
            data-testid={`memory-${name}-${m.id}`}
            disabled={action.busy || !write}
            onClick={() => edit(m, name, extra)}
          >
            {text}
          </button>
        )
        return (
          <article className="w-stack" key={`${m.id}:${m.version}`} data-testid={`memory-item-${m.id}`}>
            <small>
              {m.pinned ? '★ ' : ''}
              {m.kind} · {m.state} · v{m.version} · {m.visibility} · {m.tags.join(', ')}{' '}
              {m.expired ? t('已过期', 'Expired') : m.expiresAt}{' '}
              {hint?.duplicate && t('可能重复', 'Possible duplicate')} {hint?.review && t('待复核', 'Needs review')}{' '}
              {hint?.skillCandidate && t('建议提议技能', 'Ready for a skill proposal')}
            </small>
            <div style={{ whiteSpace: 'pre-wrap' }}>{m.content}</div>
            <div className="w-row wrap">
              <button className="w-btn" type="button" onClick={() => show(historyId === m.id ? '' : m.id)}>
                {t('来源与历史', 'Source and history')}
              </button>
              {admin && m.state !== 'forgotten' && (
                <>
                  {['candidate', 'disputed'].includes(m.state) &&
                    !m.expired &&
                    command('confirm', t('确认', 'Confirm'))}
                  {active && command(m.pinned ? 'unpin' : 'pin', m.pinned ? t('取消固定', 'Unpin') : t('固定', 'Pin'))}
                  {active && command('dispute', t('标记争议', 'Dispute'))}
                  {active && command('stale', t('标记过时', 'Mark stale'))}
                  {m.state !== 'archived' && command('archive', t('归档', 'Archive'))}
                  {active &&
                    m.kind === 'method' &&
                    issueId &&
                    !m.evidence.includes(issueId) &&
                    command('verify', t('证实已在所选工作项验证', 'Attest verification on selected issue'), {
                      issueId,
                    })}
                </>
              )}
              {editable && m.state !== 'forgotten' && command('forget', t('忘记', 'Forget'))}
              {admin && command('erase', t('彻底删除', 'Erase permanently'))}
            </div>
            {write && editable && m.state !== 'forgotten' && (
              <details>
                <summary>{t('纠错', 'Correct')}</summary>
                <form
                  className="w-stack"
                  onSubmit={(e) => {
                    e.preventDefault()
                    const data = new FormData(e.currentTarget)
                    const expiry = data.get('expires')
                    void edit(m, 'correct', {
                      content: data.get('content'),
                      expiresAt: expiry ? new Date(String(expiry)).toISOString() : m.expiresAt,
                    })
                  }}
                >
                  <textarea name="content" required defaultValue={m.content} />
                  <label>
                    {t('修改到期时间', 'Change expiry')} <input type="datetime-local" name="expires" />
                  </label>
                  <button className="w-btn" type="submit" disabled={action.busy}>
                    {t('提交复核', 'Submit for review')}
                  </button>
                </form>
              </details>
            )}
            {historyId === m.id && (
              <div>
                <Notice error={history.error} />
                <p>
                  {t('作者', 'Author')} {m.actorId} · {m.issueId} · {m.createdAt}
                </p>
                {history.data?.items.map((h) => (
                  <details key={h.version}>
                    <summary>
                      v{h.version} · {h.action} · {h.updatedAt}
                    </summary>
                    <p>
                      {h.editorId} · {h.content}
                    </p>
                    {admin &&
                      m.state !== 'forgotten' &&
                      command('restore', t('恢复为候选', 'Restore as candidate'), { restoreVersion: h.version })}
                  </details>
                ))}
                {history.data?.runs.map((r) => (
                  <div key={r.id}>Run {r.id}</div>
                ))}
              </div>
            )}
            {active && m.kind === 'method' && m.visibility === 'bot' && (
              <small>
                {t('验证工作项', 'Evidence')} · {m.evidence.join(', ') || '0'}
              </small>
            )}
            {write && active && m.kind === 'method' && m.visibility === 'bot' && m.evidence.length >= 2 && (
              <form
                className="w-row wrap"
                onSubmit={(e) => {
                  e.preventDefault()
                  const f = new FormData(e.currentTarget)
                  const skillId = f.get('skill')
                  const prior = list.data?.skills.find((s) => s.id === skillId)
                  void send('POST', base + '/skills', {
                    memoryId: m.id,
                    memoryVersion: m.version,
                    tools: f.getAll('tools'),
                    skillId: prior?.id,
                    baseVersion: prior?.version,
                  })
                }}
              >
                <select name="skill" aria-label={t('技能版本', 'Skill version')}>
                  <option value="">{t('新技能', 'New skill')}</option>
                  {Array.from(new Set(list.data?.skills.map((s) => s.id))).map((id) => (
                    <option key={id} value={id}>
                      {id}
                    </option>
                  ))}
                </select>
                {['issue.read', 'memory.read'].map((tool) => (
                  <label key={tool}>
                    <input type="checkbox" name="tools" value={tool} />
                    {tool}
                  </label>
                ))}
                <button className="w-btn" type="submit" disabled={action.busy} data-testid={'skill-propose-' + m.id}>
                  {t('提议技能', 'Propose skill')}
                </button>
              </form>
            )}
          </article>
        )
      })}
      <h3>{t('项目技能', 'Project skills')}</h3>
      <small>
        {t(
          '仅其他管理员可审批。执行时仍受 Agent 工具和技能清单限制。',
          'An independent admin must approve. Agent skill and tool limits still apply.',
        )}
      </small>
      {list.data?.skills.map((s) => (
        <div key={`${s.id}:${s.version}`} className="w-stack">
          <div>
            {s.id} v{s.version} · {s.state} · {s.tools.join(', ')}{' '}
            {!s.sourceValid && t('来源失效', 'Source unavailable')}
          </div>
          <small>
            {t('来源', 'Source')} {s.memoryId} v{s.memoryVersion} · {t('提议人', 'Proposed by')} {s.actorId} ·{' '}
            {s.reviewerId}
          </small>
          <div className="w-row wrap">
            {write &&
              admin &&
              commands[s.state].map((name) => (
                <button
                  type="button"
                  className="w-btn"
                  key={name}
                  data-testid={`skill-${name}-${s.id}-${s.version}`}
                  disabled={
                    action.busy ||
                    (s.actorId === actor.id && name !== 'disable') ||
                    (!s.sourceValid && !['disable', 'reject'].includes(name))
                  }
                  onClick={() => send('PATCH', `${base}/skills/${s.id}`, { version: s.version, action: name })}
                >
                  {names[name]}
                </button>
              ))}
          </div>
        </div>
      ))}
    </div>
  )
}
export default {
  id: 'memory',
  order: 6,
  label: ['记忆与技能', 'Memory & skills'],
  Component: MemoryPanel,
} satisfies BotPanel
