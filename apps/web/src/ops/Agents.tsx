import { useState } from 'react'
import { Bot, KeyRound, Plus, Server } from 'lucide-react'
import type { Actor, RecordItem, Run } from '../../../../packages/contracts/index.ts'
import {
  ActorOptions,
  Badge,
  fields,
  IssueLink,
  IssueSelect,
  ReasonButton,
  Results,
  split,
  str,
  Tabs,
  text,
  useOps,
  useRows,
} from './shared.tsx'

type Binding = {
  id: string
  agentId: string
  projectId: string
  adapter: string
  requirements: string[]
  status: string
}
type Runner = {
  id: string
  name: string
  status: string
  capacity: number
  environment: string[]
  lastSeen: string | null
  bindings: Binding[]
}
type Dispatch = {
  id: string
  issueId: string
  agentId: string
  status: string
  createdAt: string
  error?: string
}

export function Agents() {
  const { t, admin } = useOps()
  if (!admin) return <Directory />
  return (
    <Tabs
      tabs={{
        agents: { label: t('Agent 目录', 'Directory'), content: <Directory /> },
        runners: { label: t('运行端', 'Runners'), content: <Runners /> },
        dispatch: { label: t('调度', 'Dispatch'), content: <DispatchQueue /> },
      }}
    />
  )
}
export function RoleOptions({ agent = false }: { agent?: boolean }) {
  const { t } = useOps()
  return (
    <>
      {agent && <option value="none">{t('无权限', 'No access')}</option>}
      <option value="viewer">{t('只读', 'Viewer')}</option>
      <option value="member">{t('成员', 'Member')}</option>
      <option value="admin">{t('管理员', 'Admin')}</option>
    </>
  )
}
export function Scope() {
  const { t } = useOps()
  return (
    <label>
      {t('凭证范围', 'Credential scope')}
      <select name="scope" defaultValue="write">
        <option value="read">{t('只读', 'Read only')}</option>
        <option value="write">{t('读写', 'Read and write')}</option>
      </select>
    </label>
  )
}
export function Membership({ member }: { member: Actor }) {
  const { save, t, actor, admin } = useOps()
  if (!admin || actor.id === member.id || member.role === 'owner') return <Badge value={member.role} />
  const path = `/actors/${member.id}`
  return (
    <>
      <select
        aria-label={`${member.name} · ${t('角色', 'Role')}`}
        value={member.role}
        onChange={(e) => {
          const role = e.target.value
          if (confirm(`${member.name} · ${member.role} → ${role}?`)) void save(path, { role }, 'PATCH')
        }}
      >
        <RoleOptions agent={member.type === 'agent'} />
      </select>
      {member.status === 'active' ? (
        <ReasonButton
          path={path}
          label={t('暂停', 'Suspend')}
          target={member.name}
          patch
          body={{ status: 'suspended' }}
        />
      ) : (
        <button type="button" onClick={() => void save(path, { status: 'active' }, 'PATCH')}>
          {t('恢复', 'Resume')}
        </button>
      )}
    </>
  )
}
function Directory() {
  const { actors, t, admin, save, issues, date } = useOps()
  const runs = useRows<Run>('/runs', true)
  const runners = useRows<Runner>('/runners', true, admin)
  const queue = useRows<Dispatch>('/dispatch', true, admin)
  const agents = actors.filter((a) => a.type === 'agent')
  return (
    <div className="o-stack">
      {admin && (
        <form
          className="o-card o-form"
          onSubmit={async (e) => {
            const form = e.currentTarget,
              f = fields(e)
            if (
              await save('/agents', {
                name: text(f, 'name'),
                capabilities: split(text(f, 'capabilities')),
                role: text(f, 'role'),
                scope: text(f, 'scope'),
              })
            )
              form.reset()
          }}
        >
          <label>
            {t('Agent 名称', 'Agent name')}
            <input data-testid="agent-name" name="name" required maxLength={100} />
          </label>
          <label>
            {t('能力，逗号分隔', 'Capabilities, comma-separated')}
            <input data-testid="agent-capabilities" name="capabilities" placeholder="TypeScript, QA" />
          </label>
          <label>
            {t('空间角色', 'Workspace role')}
            <select name="role" defaultValue="none">
              <RoleOptions agent />
            </select>
          </label>
          <Scope />
          <button type="submit" className="o-primary" data-testid="agent-create">
            <Plus size={15} />
            {t('注册 Agent', 'Register agent')}
          </button>
        </form>
      )}
      <h2>
        {t('空间内的 Agent', 'Workspace agents')} · {agents.length}
      </h2>
      <Results query={runs} empty={false}>
        {null}
      </Results>
      {admin && (
        <>
          <Results query={runners} empty={false}>
            {null}
          </Results>
          <Results query={queue} empty={false}>
            {null}
          </Results>
        </>
      )}
      {agents.map((a: Actor & { capacity?: number }) => {
        const bound = runners.items.filter((r) => r.bindings.some((b) => b.agentId === a.id && b.status === 'paired'))
        const active = runs.items.filter(
          (r) => r.actorId === a.id && r.status === 'running' && Date.parse(r.leaseUntil) > Date.now(),
        ).length
        const waiting = queue.items.filter((d) => d.agentId === a.id && d.status === 'queued').length
        const last = bound
          .map((r) => r.lastSeen)
          .filter((v): v is string => !!v)
          .sort()
          .at(-1)
        const tokenPath = `/agents/${a.id}/token`
        const assigned = issues.filter((i) => i.assigneeId === a.id)
        return (
          <div className="o-card o-stack" key={a.id}>
            <div className="o-row">
              <Bot size={18} />
              <strong>{a.name}</strong>
              <Badge value={a.status} />
              {a.capacity !== undefined && active >= a.capacity && <Badge value="full" label={t('容量已满', 'Full')} />}
              {bound.length > 0 && <Badge value={bound.some((r) => r.status === 'online') ? 'online' : 'offline'} />}
              <span className="o-grow" />
              <Membership member={a} />
            </div>
            <div className="o-row o-meta">
              <span>
                {t('执行中', 'Running')} {active} / {a.capacity ?? '—'}
              </span>
              {admin && (
                <>
                  <span>
                    {t('排队', 'Queued')} {waiting}
                  </span>
                  <span>
                    {t('运行端', 'Runners')} {bound.map((r) => r.name).join(', ') || '—'}
                  </span>
                  {last && (
                    <span>
                      {t('最后在线', 'Last seen')} {date(last)}
                    </span>
                  )}
                </>
              )}
              {a.capabilities.map((skill) => (
                <Badge key={skill} value="skill" label={skill} />
              ))}
            </div>
            <details>
              <summary>
                {t('负责工作', 'Assigned work')} · {assigned.length}
              </summary>
              {assigned.map((i) => (
                <div key={i.id}>
                  <IssueLink id={i.id} />
                </div>
              ))}
            </details>
            {admin && (
              <details>
                <summary>{t('能力、容量与凭证', 'Capabilities, capacity and credentials')}</summary>
                <div className="o-stack">
                  <code>{a.id}</code>
                  <form
                    className="o-form"
                    onSubmit={(e) => {
                      const f = fields(e)
                      void save(`/actors/${a.id}`, { capabilities: split(text(f, 'skills')) }, 'PATCH')
                    }}
                  >
                    <label>
                      {t('能力，逗号分隔', 'Capabilities, comma-separated')}
                      <input name="skills" defaultValue={a.capabilities.join(', ')} />
                    </label>
                    <button type="submit">{t('保存能力', 'Save capabilities')}</button>
                  </form>
                  <form
                    className="o-form"
                    onSubmit={(e) => {
                      const f = fields(e)
                      void save(`/actors/${a.id}/capacity`, { capacity: Number(text(f, 'capacity')) })
                    }}
                  >
                    <label>
                      {t('并行容量', 'Concurrency')}
                      <input name="capacity" type="number" min="0" max="100" required defaultValue={a.capacity} />
                    </label>
                    <button type="submit">{t('设置容量', 'Set capacity')}</button>
                  </form>
                  <form
                    className="o-form"
                    onSubmit={(e) => {
                      const f = fields(e)
                      if (confirm(`${a.name} · ${t('旧凭证将失效，继续？', 'Invalidate existing credentials?')}`))
                        void save(tokenPath, { scope: text(f, 'scope') })
                    }}
                  >
                    <Scope />
                    <button type="submit">
                      <KeyRound size={14} />
                      {t('轮换凭证', 'Rotate token')}
                    </button>
                    <button
                      type="button"
                      className="o-danger"
                      onClick={() => {
                        const reason = prompt(`${a.name} · ${t('撤销凭证的理由', 'Reason for revocation')}`)?.trim()
                        if (reason) void save(tokenPath, { reason }, 'DELETE')
                      }}
                    >
                      {t('撤销凭证', 'Revoke token')}
                    </button>
                  </form>
                </div>
              </details>
            )}
          </div>
        )
      })}
    </div>
  )
}
function Pair({ id }: { id?: string }) {
  const { project, t, save } = useOps()
  return (
    <form
      className="o-form"
      onSubmit={async (e) => {
        const form = e.currentTarget,
          f = fields(e)
        const binding = {
          projectId: project.id,
          agentId: text(f, 'agentId'),
          adapter: text(f, 'adapter'),
          requirements: split(text(f, 'requirements')),
        }
        if (
          await save(
            id ? `/runners/${id}/bindings` : '/runners',
            id ? binding : { ...binding, name: text(f, 'name'), capacity: Number(text(f, 'capacity')) },
          )
        )
          form.reset()
      }}
    >
      {!id && (
        <>
          <label>
            {t('运行端名称', 'Runner name')}
            <input required name="name" data-testid="runner-name" />
          </label>
          <label>
            {t('容量', 'Capacity')}
            <input required type="number" min="1" name="capacity" defaultValue="1" />
          </label>
        </>
      )}
      <label>
        Agent
        <select required name="agentId">
          <ActorOptions agents />
        </select>
      </label>
      <label>
        {t('适配器', 'Adapter')}
        <select name="adapter">
          <option value="codex">Codex</option>
          <option value="claude">Claude Code</option>
        </select>
      </label>
      <label>
        {t('环境要求', 'Requirements')}
        <input name="requirements" placeholder="linux, git" />
      </label>
      <button type="submit" className="o-primary" data-testid={id ? `bind-${id}` : 'runner-create'}>
        {id ? t('新增绑定', 'Add binding') : t('生成配对码', 'Create pairing code')}
      </button>
    </form>
  )
}
function Runners() {
  const { t, who, date, project } = useOps()
  const runners = useRows<Runner>('/runners', true)
  return (
    <>
      <div className="o-card">
        <Pair />
      </div>
      <p>
        {t(
          '配对不会授予业务权限。停止后需重新绑定，外部进程可能仍在运行。',
          'Pairing grants no business permissions. Stopped runners need new bindings. External processes may still run.',
        )}
      </p>
      <Results query={runners} empty={!runners.items.length}>
        {runners.items.map((r) => (
          <div key={r.id} className="o-card o-stack">
            <div className="o-row">
              <Server size={16} />
              <strong>{r.name}</strong>
              <Badge value={r.status} />
              {t('容量', 'Capacity')} {r.capacity}
              <span className="o-grow" />
              {r.status !== 'stopped' && (
                <ReasonButton path={`/runners/${r.id}/stop`} target={r.name} label={t('紧急停止', 'Emergency stop')} />
              )}
            </div>
            <p>
              {r.environment.join(', ')} · {t('最后在线', 'Last seen')} {r.lastSeen ? date(r.lastSeen) : '—'}
            </p>
            {r.bindings.map((b) => (
              <div className="o-row" key={b.id}>
                <strong>{who(b.agentId)}</strong> {b.adapter} · {b.projectId === project.id ? project.key : b.projectId}{' '}
                <Badge value={b.status} />
                {b.requirements.join(', ')}
                <code>{b.id}</code>
                {b.status !== 'revoked' && (
                  <ReasonButton
                    path={`/bindings/${b.id}/revoke`}
                    target={b.id}
                    label={t('撤销绑定', 'Revoke binding')}
                  />
                )}
              </div>
            ))}
            <details>
              <summary>{t('新增绑定', 'Add binding')}</summary>
              <Pair id={r.id} />
            </details>
          </div>
        ))}
      </Results>
    </>
  )
}
function DispatchQueue() {
  const { t, save, issues, actors, who, date } = useOps()
  const queue = useRows<Dispatch>('/dispatch', true)
  const assigned = issues.filter((i) =>
    actors.some((a) => a.type === 'agent' && a.id === i.assigneeId && a.status === 'active'),
  )
  return (
    <>
      <form
        className="o-card o-form"
        onSubmit={(e) => {
          const f = fields(e),
            issueId = text(f, 'issueId')
          void save('/dispatch', {
            issueId,
            agentId: assigned.find((i) => i.id === issueId)?.assigneeId,
            requirements: split(text(f, 'requirements')),
          })
        }}
      >
        <IssueSelect items={assigned} />
        <label>
          {t('环境要求', 'Requirements')}
          <input name="requirements" placeholder="linux, git" />
        </label>
        <button type="submit" className="o-primary">
          {t('调度给负责 Agent', 'Dispatch to assigned agent')}
        </button>
      </form>
      <Results query={queue} empty={!queue.items.length}>
        {queue.items.map((d) => (
          <div className="o-card o-row" key={d.id}>
            <IssueLink id={d.issueId} />
            {who(d.agentId)}
            <Badge value={d.status} />
            {date(d.createdAt)} {d.error}
          </div>
        ))}
      </Results>
    </>
  )
}
export function Runs() {
  const { t, actor, admin, save, who, date, issues } = useOps()
  const [filter, setFilter] = useState('')
  const runs = useRows<Run>('/runs', true)
  const checkpoints = useRows<RecordItem>('/records?kind=checkpoint', true)
  const items = runs.items.filter((r) => !filter || r.status === filter)
  return (
    <>
      <div className="o-row">
        <label>
          {t('执行状态', 'Run status')}
          <select value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="">{t('全部', 'All')}</option>
            {['running', 'suspended', 'succeeded', 'failed', 'lost', 'canceled'].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <span>
          {t(
            '停止会撤销执行权，不保证外部进程已终止。',
            'Stopping revokes execution rights. External processes may still run.',
          )}
        </span>
      </div>
      <Results query={checkpoints} empty={false}>
        {null}
      </Results>
      <Results query={runs} empty={!items.length}>
        {items.map((r) => {
          const latest = checkpoints.items.find((c) => c.data.runId === r.id)
          const revision = issues.find((i) => i.id === r.issueId)?.revision
          const expired = r.status === 'running' && Date.parse(r.leaseUntil) <= Date.now()
          const live = !expired && ['running', 'suspended'].includes(r.status)
          return (
            <div className="o-card o-stack" key={r.id}>
              <div className="o-row">
                <IssueLink id={r.issueId} />
                {expired ? <Badge value="lost" label={t('租约已过期', 'Lease expired')} /> : <Badge value={r.status} />}
                {who(r.actorId)}
                <span className="o-grow" />
                {live && r.data?.scope !== 'read' && actor.id === r.actorId && (
                  <button
                    type="button"
                    onClick={() => void save(`/runs/${r.id}/${r.status === 'running' ? 'suspend' : 'resume'}`, {})}
                  >
                    {r.status === 'running' ? t('暂停', 'Suspend') : t('恢复', 'Resume')}
                  </button>
                )}
                {live && (admin || actor.id === r.actorId) && (
                  <span data-testid={`stop-${r.id}`}>
                    <ReasonButton path={`/runs/${r.id}/cancel`} target={r.id} label={t('紧急停止', 'Emergency stop')} />
                  </span>
                )}
              </div>
              <div className="o-row o-meta">
                <code>{r.id}</code>
                <span>
                  {t('修订', 'Revision')} {r.revision}
                  {revision && revision !== r.revision ? ` → ${revision}` : ''}
                </span>
                {str(r.data?.scope)}
                <span>
                  {t('更新', 'Updated')} {date(r.updatedAt)}
                </span>
                {r.status === 'running' && (
                  <span>
                    {t('租约到期', 'Lease expires')} {date(r.leaseUntil)}
                  </span>
                )}
              </div>
              {latest && (
                <div>
                  {t('检查点', 'Checkpoint')} · {str(latest.data.summary)}
                </div>
              )}
              {!!str(r.data?.summary) && <div>{str(r.data?.summary)}</div>}
            </div>
          )
        })}
      </Results>
    </>
  )
}
