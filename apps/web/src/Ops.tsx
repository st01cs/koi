import { idempotencyKey } from './idempotency.ts'
import { useEffect, useRef, useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Bot, ChartColumn, Copy, Inbox as InboxIcon, RefreshCw, Settings2, Workflow, Activity, X } from 'lucide-react'
import { Context, message, str, type OpsContext, type OpsProps } from './ops/shared.tsx'
import { Agents, Runs } from './ops/Agents.tsx'
import { Settings } from './ops/Settings.tsx'
import { Inbox } from './ops/Inbox.tsx'
import { Automation } from './ops/Automation.tsx'
import { Reports } from './ops/Reports.tsx'
import './ops/ops.css'

export default function Ops(props: OpsProps) {
  return (
    <Panel
      key={[props.client.workspace, props.actor.id, props.actor.role, props.project.id, props.page].join(':')}
      {...props}
    />
  )
}
function Panel(props: OpsProps) {
  const { client, project, actor, lang, page, actors } = props
  const t = (zh: string, en: string) => (lang === 'zh' ? zh : en)
  const settings = client.version === 'v2' ? t('空间设置', 'Workspace settings') : t('设置', 'Settings')
  const pages = {
    agents: [Bot, t('Agent 运维', 'Agents'), Agents],
    runs: [Activity, t('执行记录', 'Runs'), Runs],
    settings: [Settings2, settings, Settings],
    inbox: [InboxIcon, t('收件箱', 'Inbox'), Inbox],
    automation: [Workflow, t('自动化与集成', 'Automation & integrations'), Automation],
    reports: [ChartColumn, t('项目报表', 'Project reports'), Reports],
  } as const satisfies Record<OpsProps['page'], readonly [typeof Bot, string, React.ComponentType]>
  const automation = client.version === 'v2' && page === 'automation'
  const [Icon, title, Section] = pages[automation ? 'settings' : page]
  const [queries] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0, gcTime: 0 } } }),
  )
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null)
  const [secret, setSecret] = useState('')
  const [copy, setCopy] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const pending = useRef<{ input: string; key: string; busy: boolean } | null>(null)
  useEffect(() => {
    if (secret) dialog.current?.showModal()
  }, [secret])
  useEffect(() => {
    if (!notice || notice.error) return
    const timer = setTimeout(() => setNotice(null), 3000)
    return () => clearTimeout(timer)
  }, [notice])
  function refresh() {
    void queries.invalidateQueries()
    props.refresh()
  }
  const save: OpsContext['save'] = async (path, body, method = 'POST') => {
    if (pending.current?.busy) return false
    const input = JSON.stringify([method, path, body])
    const key = pending.current?.input === input ? pending.current.key : idempotencyKey()
    pending.current = { input, key, busy: true }
    setBusy(true)
    setNotice(null)
    try {
      const result = await client.request<Record<string, unknown> | undefined>(method, path, body, key)
      pending.current = null
      const credential = str(result?.token) || str(result?.secret) || str(result?.pairCode)
      if (credential) {
        setCopy('')
        setSecret(credential)
      }
      setNotice({ error: false, text: t('已保存', 'Saved') })
      refresh()
      return true
    } catch (e) {
      pending.current = { input, key, busy: false }
      setNotice({ error: true, text: message(e) })
      return false
    } finally {
      setBusy(false)
    }
  }
  const value: OpsContext = {
    ...props,
    t,
    save,
    admin: ['admin', 'owner'].includes(actor.role),
    writable: actor.role !== 'viewer',
    who: (id) => actors.find((a) => a.id === id)?.name ?? id.slice(0, 8),
    date: (value) =>
      new Date(value).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US', {
        dateStyle: 'medium',
        timeStyle: 'short',
      }),
  }
  return (
    <QueryClientProvider client={queries}>
      <Context.Provider value={value}>
        <div className="ops" data-testid={`ops-${page}`}>
          <div className="o-wrap">
            <div className="o-head">
              <Icon size={21} />
              <h1>{title}</h1>
              <span>{project.key}</span>
              <button type="button" data-testid="ops-refresh" aria-label={t('刷新', 'Refresh')} onClick={refresh}>
                <RefreshCw size={15} />
              </button>
            </div>
            {notice && (
              <div className={`o-toast ${notice.error ? 'o-alert' : ''}`} role={notice.error ? 'alert' : 'status'}>
                {notice.text}
                <button type="button" aria-label={t('关闭', 'Dismiss')} onClick={() => setNotice(null)}>
                  <X size={14} />
                </button>
              </div>
            )}
            <fieldset className="o-stack" disabled={busy} aria-busy={busy}>
              {automation ? <Settings automation /> : <Section />}
            </fieldset>
          </div>
          {secret && (
            <dialog ref={dialog} aria-labelledby="ops-secret-label" onClose={() => setSecret('')}>
              <h2 id="ops-secret-label">
                {t('凭证只显示一次，请安全保存', 'Save this credential now. It appears only once.')}
              </h2>
              <input
                readOnly
                data-testid="ops-secret"
                aria-label={t('凭证', 'Credential')}
                value={secret}
                onFocus={(e) => e.target.select()}
              />
              <div className="o-row">
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(secret)
                      setCopy(t('已复制', 'Copied'))
                    } catch {
                      setCopy(t('请手动复制', 'Copy manually'))
                    }
                  }}
                >
                  <Copy size={14} />
                  {copy || t('复制', 'Copy')}
                </button>
                <button
                  type="button"
                  className="o-primary"
                  data-testid="secret-close"
                  onClick={() => dialog.current?.close()}
                >
                  {t('关闭', 'Close')}
                </button>
              </div>
            </dialog>
          )}
        </div>
      </Context.Provider>
    </QueryClientProvider>
  )
}
