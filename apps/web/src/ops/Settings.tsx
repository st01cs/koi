import { Bot, Plus, UserRound } from 'lucide-react'
import { useState } from 'react'
import type { Project, RecordItem } from '../../../../packages/contracts/index.ts'
import { issueTypes } from '../model.ts'
import RunnerSettings from '../runners/RunnerSettings.tsx'
import { actorLabel } from '../ui.tsx'
import { Membership, RoleOptions, Scope } from './Agents.tsx'
import { Automation } from './Automation.tsx'
import {
  ActorOptions,
  Badge,
  fields,
  IssueLink,
  Results,
  split,
  str,
  strings,
  Tabs,
  text,
  useOps,
  useRows,
} from './shared.tsx'
import { UpgradePreview } from './UpgradePreview.tsx'

type Workflow = Pick<Project, 'statuses' | 'transitions'> & {
  roles?: Record<string, string[]>
  required?: string[]
  waitForChildren?: boolean
}
export function Settings({ automation = false }: { automation?: boolean }) {
  const { t, client, actor, actors } = useOps()
  return (
    <Tabs
      initial={automation ? 'automation' : 'members'}
      tabs={{
        members: { label: t('成员', 'Members'), content: <Members /> },
        workflow: { label: t('工作流', 'Workflow'), content: <Workflows /> },
        ...(client.version === 'v2' && {
          runners: { label: 'Runner', content: <RunnerSettings {...{ actor, actors, client }} /> },
          automation: { label: t('自动化', 'Automation'), content: <Automation /> },
        }),
        teams: { label: t('团队', 'Teams'), content: <DirectoryRecords kind="team" /> },
        components: { label: t('组件', 'Components'), content: <DirectoryRecords kind="component" /> },
        releases: { label: t('发布', 'Releases'), content: <DirectoryRecords kind="release" /> },
        audit: { label: t('审计', 'Audit'), content: <Audit /> },
      }}
    />
  )
}
function Members() {
  const { admin, writable, actor, actors, t, project, save, client } = useOps()
  return (
    <>
      {client.version === 'v1' &&
        client.workspace &&
        admin &&
        actor.type === 'human' &&
        actor.status === 'active' &&
        actors.some((a) => a.id === actor.id) && <UpgradePreview />}
      {client.version === 'v2' && writable && actor.type === 'human' && (
        <form
          className="o-form o-card"
          key={actor.username}
          onSubmit={(e) => {
            const username = text(fields(e), 'username')
            void save('/profile/username', { username }, 'PATCH')
          }}
        >
          <label>
            {t('我的用户名', 'My username')}
            <input
              data-testid="member-username"
              name="username"
              defaultValue={actor.username ?? ''}
              autoCapitalize="none"
              required
            />
          </label>
          <button type="submit" data-testid="member-rename">
            {t('更新用户名', 'Update username')}
          </button>
        </form>
      )}
      {admin && (
        <form
          className="o-form o-card"
          onSubmit={async (e) => {
            const form = e.currentTarget,
              f = fields(e)
            if (await save('/members', { email: text(f, 'email'), role: text(f, 'role') })) form.reset()
          }}
        >
          <label>
            {t('已注册的邮箱', 'Registered email')}
            <input data-testid="member-email" required type="email" name="email" />
          </label>
          <label>
            {t('空间角色', 'Workspace role')}
            <select defaultValue="member" name="role">
              <RoleOptions />
            </select>
          </label>
          <button type="submit" className="o-primary" data-testid="member-add">
            <Plus size={14} />
            {t('添加成员', 'Add member')}
          </button>
        </form>
      )}
      <h2>
        {t('空间成员', 'Workspace members')} · {actors.length}
      </h2>
      <div className="o-card">
        {actors.map((a) => (
          <div key={a.id} className="o-line o-row">
            {a.type === 'bot' ? <Bot size={15} /> : <UserRound size={15} />}
            <strong>{a.name}</strong>
            {a.username && <span>@{a.username}</span>}
            {a.type === 'agent' && <Badge value="Agent" />}
            {a.type === 'bot' && <Badge value="Bot" />}
            {actor.id === a.id && t('我', 'You')}
            <Badge value={a.status} />
            <span className="o-grow" />
            {a.type === 'bot' ? <Badge value={a.role} /> : <Membership member={a} />}
          </div>
        ))}
      </div>
      {admin && (
        <form
          className="o-card o-form"
          onSubmit={(e) => {
            const f = fields(e)
            const actorId = text(f, 'actorId'),
              role = text(f, 'role')
            if (confirm(`${project.key} · ${actors.find((a) => a.id === actorId)?.name} → ${role}?`))
              void save(`/projects/${project.id}/roles`, { actorId, role })
          }}
        >
          <label>
            {t('项目访问权限', 'Project access')} · {project.key}
            <select required name="actorId">
              {actors
                .filter((a) => a.id !== actor.id)
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {actorLabel(a)}
                  </option>
                ))}
            </select>
          </label>
          <label>
            {t('变更', 'Change')}
            <select name="role">
              <option value="member">{t('恢复访问', 'Restore access')}</option>
              <option value="none">{t('禁止访问并停止执行', 'Deny access and cancel runs')}</option>
            </select>
          </label>
          <button type="submit">{t('应用变更', 'Apply change')}</button>
        </form>
      )}
      {writable && actor.type === 'human' && (
        <>
          <h2>{t('个人访问凭证', 'Personal access token')}</h2>
          <form
            className="o-form o-card"
            onSubmit={(e) => {
              const f = fields(e)
              void save('/tokens', { scope: text(f, 'scope'), days: Number(text(f, 'days')) })
            }}
          >
            <Scope />
            <label>
              {t('有效天数', 'Valid days')}
              <input type="number" min="1" max="365" name="days" defaultValue="30" required />
            </label>
            <button type="submit">{t('生成凭证', 'Issue token')}</button>
          </form>
        </>
      )}
    </>
  )
}
function Workflows() {
  const { project, admin, t, save, issues } = useOps()
  const [type, setType] = useState('')
  const workflows = (project as Project & { workflows?: Record<string, Workflow> }).workflows ?? {}
  const types = new Set([...issueTypes, ...Object.keys(workflows), ...issues.map((i) => i.type)])
  const current = workflows[type] ?? project
  return (
    <>
      {admin && (
        <form
          className="o-form"
          onSubmit={(e) => {
            const f = fields(e)
            void save(`/projects/${project.id}`, { name: text(f, 'name') }, 'PATCH')
          }}
        >
          <label>
            {t('项目名称', 'Project name')}
            <input name="name" defaultValue={project.name} required />
          </label>
          <button type="submit">{t('重命名', 'Rename')}</button>
        </form>
      )}
      <label>
        {t('工作项类型', 'Issue type')}
        <select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">{t('项目默认', 'Project default')}</option>
          {Array.from(types, (x) => (
            <option key={x} value={x}>
              {x}
              {workflows[x] ? ' •' : ''}
            </option>
          ))}
        </select>
      </label>
      <Editor key={type + JSON.stringify(current)} type={type} current={current} workflows={workflows} />
    </>
  )
}
function Editor({
  current,
  workflows,
  type,
}: {
  current: Workflow
  workflows: Record<string, Workflow>
  type: string
}) {
  const { admin, t, project, save } = useOps()
  const [draft, setDraft] = useState(current.statuses.join(', '))
  const statuses = split(draft)
  const path = `/projects/${project.id}`
  return (
    <form
      className="o-stack"
      onSubmit={(e) => {
        const f = fields(e)
        const transitions = Object.fromEntries(statuses.map((s, i) => [s, f.getAll(`to${i}`).map(String)]))
        const roles = Object.fromEntries(statuses.map((s, i) => [s, f.getAll(`role${i}`).map(String)]))
        const workflow = {
          statuses,
          transitions,
          roles,
          waitForChildren: f.has('waitForChildren'),
          required: split(text(f, 'required')),
        }
        void save(path, type ? { workflows: { ...workflows, [type]: workflow } } : { statuses, transitions }, 'PATCH')
      }}
    >
      <label>
        {t('状态，逗号分隔', 'Statuses, comma-separated')}
        <input required disabled={!admin} value={draft} onChange={(e) => setDraft(e.target.value)} />
      </label>
      {type && (
        <label>
          <input disabled={!admin} type="checkbox" name="waitForChildren" defaultChecked={current.waitForChildren} />
          {t('完成前必须关闭全部子项', 'Require all children closed before completion')}
        </label>
      )}
      <h2>{t('可转换到的状态', 'Allowed transitions')}</h2>
      <div className="o-card">
        {statuses.map((s, i) => (
          <div className="o-line o-stack" key={s}>
            <strong>{s}</strong>
            <div className="o-row">
              {statuses
                .filter((x) => x !== s)
                .map((x) => (
                  <label key={x}>
                    <input
                      type="checkbox"
                      name={`to${i}`}
                      value={x}
                      disabled={!admin}
                      defaultChecked={current.transitions[s]?.includes(x)}
                    />
                    {x}
                  </label>
                ))}
            </div>
            {type && (
              <div className="o-row o-meta">
                {t('可进入此状态的角色', 'May enter this status')}
                {['member', 'admin'].map((r) => (
                  <label key={r}>
                    <input
                      type="checkbox"
                      name={`role${i}`}
                      value={r}
                      defaultChecked={current.roles?.[s]?.includes(r) ?? true}
                      disabled={!admin}
                    />
                    {r}
                  </label>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
      {type && (
        <label>
          {t('完成时必填的自定义字段，逗号分隔', 'Custom fields required for Done, comma-separated')}
          <input name="required" defaultValue={current.required?.join(', ')} disabled={!admin} />
        </label>
      )}
      {admin && (
        <div className="o-row">
          <button type="submit" data-testid="workflow-save" disabled={!statuses.length} className="o-primary">
            {t('保存工作流', 'Save workflow')}
          </button>
          {workflows[type] && (
            <button
              type="button"
              onClick={() => {
                if (confirm(`${type} · ${t('恢复项目默认工作流？', 'Use the project default?')}`)) {
                  const next = { ...workflows }
                  delete next[type]
                  void save(path, { workflows: next }, 'PATCH')
                }
              }}
            >
              {t('恢复默认', 'Use default')}
            </button>
          )}
        </div>
      )}
    </form>
  )
}
function DirectoryRecords({ kind }: { kind: 'team' | 'release' | 'component' }) {
  const { project, t, save, writable, who, actor, admin } = useOps()
  const team = kind === 'team',
    release = kind === 'release'
  const records = useRows<RecordItem>(`/records?kind=${kind}${team ? '' : `&projectId=${project.id}`}`)
  function editor(record?: RecordItem) {
    return (
      <form
        className="o-form"
        onSubmit={async (e) => {
          const form = e.currentTarget,
            f = fields(e)
          const data = {
            name: text(f, 'name'),
            ...(team
              ? { memberIds: f.getAll('memberIds') }
              : release
                ? { date: text(f, 'date'), status: text(f, 'status') }
                : {}),
          }
          if (record) await save(`/records/${record.id}`, { data }, 'PATCH')
          else if (await save('/records', { kind, data, ...(!team && { projectId: project.id }) })) form.reset()
        }}
      >
        <label>
          {t('名称', 'Name')}
          <input name="name" required defaultValue={str(record?.data.name)} />
        </label>
        {team && (
          <label>
            {t('成员，可多选', 'Members, multiple')}
            <select name="memberIds" multiple defaultValue={strings(record?.data.memberIds)}>
              <ActorOptions />
            </select>
          </label>
        )}
        {release && (
          <>
            <label>
              {t('发布日期', 'Release date')}
              <input type="date" name="date" defaultValue={str(record?.data.date)} />
            </label>
            <label>
              {t('状态', 'Status')}
              <select name="status" defaultValue={str(record?.data.status)}>
                <option value="planned">{t('计划中', 'Planned')}</option>
                <option value="released">{t('已发布', 'Released')}</option>
              </select>
            </label>
          </>
        )}
        <button type="submit" className="o-primary">
          {record ? t('保存', 'Save') : t('创建', 'Create')}
        </button>
      </form>
    )
  }
  return (
    <>
      {writable && editor()}
      <Results query={records} empty={!records.items.length}>
        {records.items.map((r) => (
          <div className="o-card" key={r.id}>
            <div className="o-row">
              <strong>{str(r.data.name)}</strong>
              {strings(r.data.memberIds).map(who).join(', ')} {str(r.data.date)} {str(r.data.status)}
            </div>
            {writable && (admin || actor.id === r.actorId) && (
              <details>
                <summary>{t('编辑', 'Edit')}</summary>
                {editor(r)}
              </details>
            )}
          </div>
        ))}
      </Results>
    </>
  )
}
function Audit() {
  const { t, who, date } = useOps()
  const [offset, setOffset] = useState(0)
  const events = useRows<{
    id: string
    action: string
    actorId: string
    issueId: string | null
    createdAt: string
    data: Record<string, unknown>
  }>(`/events?limit=50&offset=${offset}`)
  return (
    <>
      <div className="o-row">
        <button type="button" disabled={!offset} onClick={() => setOffset(offset - 50)}>
          {t('上一页', 'Previous')}
        </button>
        <button type="button" disabled={events.items.length < 50} onClick={() => setOffset(offset + 50)}>
          {t('下一页', 'Next')}
        </button>
      </div>
      <Results query={events} empty={!events.items.length}>
        {events.items.map((e) => (
          <div className="o-line" key={e.id}>
            <div className="o-row">
              <strong>{e.action}</strong>
              {who(e.actorId)}
              {e.issueId && <IssueLink id={e.issueId} />}
              <span>{date(e.createdAt)}</span>
            </div>
            <p>
              {e.id} {str(e.data.reason)}
            </p>
          </div>
        ))}
      </Results>
    </>
  )
}
