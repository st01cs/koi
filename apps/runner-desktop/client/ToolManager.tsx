import { useEffect, useEffectEvent, useState } from 'react'
import type { Catalog } from '../../../packages/runner-contracts/tools.ts'
import './ToolManager.css'

type Props = {
  zh: boolean
  call: (input: unknown) => Promise<unknown>
  pick?: ((directory: boolean) => Promise<string | null>) | undefined
}
type Item = Catalog['items'][number]
type Change =
  | { action: 'removeTool'; path: string }
  | { action: 'bindTool'; path: string; id: string }
  | { action: 'preferTool' | 'checkTool'; path: string; fingerprint: string }
  | { action: 'repairTool'; path: string; fingerprint: string; replacement: string }
  | { action: 'setRuntime'; path: string; fingerprint: string; runtime: string }

export function ToolManager({ zh, call, pick }: Props) {
  const t = (cn: string, en: string) => (zh ? cn : en)
  const [catalog, setCatalog] = useState<Catalog>()
  const [busy, setBusy] = useState(true)
  const [path, setPath] = useState('')
  const [pending, setPending] = useState<Change>()
  const [problem, setProblem] = useState('')
  const [notice, setNotice] = useState('')
  const errors: Record<string, string> = {
    invalid: t('请选择有效的工具文件或目录。', 'Choose a valid tool file or directory.'),
    busy: t('工具正在使用中。请稍后重试。', 'Tool in use. Try again later.'),
    changed: t(
      '文件已变化。请刷新并核对指纹后修复。',
      'File changed. Refresh and review the fingerprint before repairing.',
    ),
    denied: t('访问被拒绝。请检查文件权限。', 'Access denied. Check file permissions.'),
    startup: t('启动失败。请检查工具和 Node 路径。', 'Startup failed. Check the tool and Node paths.'),
    incompatible: t(
      '版本不兼容。请选择兼容的工具或 Node。',
      'Incompatible version. Choose a compatible tool or Node executable.',
    ),
    limit: t('已达上限。请先移除不用的条目。', 'Limit reached. Remove unused entries first.'),
    missingRuntime: t('找不到 Node。请指定 Node 可执行文件。', 'Node not found. Select a Node executable.'),
    picker: t('无法打开选择器。请手动输入路径。', 'Picker unavailable. Enter the path manually.'),
  }
  const states = {
    failed: t('验证失败，已禁止执行。请重试或修复。', 'Verification failed. Execution blocked. Retry or repair.'),
    ready: t('文件可用', 'Available'),
    missing: t('文件缺失', 'Missing'),
    changed: t('指纹变化', 'Fingerprint changed'),
    missingRuntime: t('缺少 Node', 'Node missing'),
    unsupportedRuntime: t('Node 版本不支持', 'Unsupported Node'),
  }
  const labels = {
    removeTool: t('移除', 'Remove'),
    bindTool: t('更新账号绑定', 'Update account binding'),
    checkTool: t('验证版本', 'Verify version'),
    preferTool: t('设为默认', 'Set as default'),
    repairTool: t('修复', 'Repair'),
    setRuntime: t('设置 Node', 'Set Node'),
  }
  const refresh = async (input: Change | { action: 'catalog' } | { action: 'addTool'; path: string }) => {
    setBusy(true)
    setNotice('')
    setProblem('')
    try {
      const result = (await call(input)) as Catalog
      if (!Array.isArray(result?.items) || !Array.isArray(result.accounts) || !Array.isArray(result.directories)) {
        setProblem(result?.problem || 'failed')
        return
      }
      setCatalog(result)
      setProblem(result.problem ?? '')
      setPending(undefined)
      if (!result.problem) {
        if (input.action === 'addTool') setPath('')
        if (input.action !== 'catalog')
          setNotice(
            input.action === 'checkTool'
              ? t('版本验证通过。', 'Version verified.')
              : t('已更新工具列表。', 'Tool list updated.'),
          )
      }
    } catch {
      setProblem('failed')
    } finally {
      setBusy(false)
    }
  }
  const load = useEffectEvent(() => refresh({ action: 'catalog' }))
  useEffect(() => {
    void load()
  }, [])
  function browse(directory: boolean, update: (value: string) => void) {
    if (!pick) return null
    return (
      <button
        type="button"
        onClick={async () => {
          setBusy(true)
          setProblem('')
          setNotice('')
          try {
            const value = await pick(directory)
            if (value) update(value)
          } catch {
            setProblem('picker')
          } finally {
            setBusy(false)
          }
        }}
      >
        {directory ? t('选择目录', 'Choose directory') : t('选择文件', 'Choose file')}
      </button>
    )
  }
  function review(change: Change) {
    setPending(change)
    setNotice('')
    setProblem('')
  }
  function confirmation(change: Change) {
    const { action } = change
    const affected = new Set(
      catalog?.items
        .filter(
          (item) =>
            item.path === change.path ||
            (action === 'removeTool' && item.path.startsWith(`${change.path}/`)) ||
            (action === 'preferTool' && item.name === catalog.items.find((i) => i.path === change.path)?.name) ||
            (action === 'bindTool' && item.path === catalog.accounts.find((a) => a.id === change.id)?.path),
        )
        .flatMap((item) => item.agents),
    )
    return (
      <div className="tm-review">
        <strong>{labels[action]}</strong> <code>{change.path || t('跟随默认', 'Use default')}</code>
        {change.action === 'repairTool' && (
          <>
            <label>
              {t(
                '更新指纹请保留原路径，文件已移动请填写新路径。',
                'Keep the path to accept an updated fingerprint, or enter the moved file’s new path.',
              )}
              <input
                value={change.replacement}
                onChange={(e) => setPending({ ...change, replacement: e.target.value })}
              />
            </label>
            {browse(false, (replacement) => setPending({ ...change, replacement }))}
          </>
        )}
        {change.action === 'setRuntime' && (
          <>
            <label>
              {t('Node 可执行文件路径（留空自动查找）', 'Node executable path (leave blank for automatic discovery)')}
              <input value={change.runtime} onChange={(e) => setPending({ ...change, runtime: e.target.value })} />
            </label>
            <div className="rd-line">
              {browse(false, (runtime) => setPending({ ...change, runtime }))}
              <button type="button" onClick={() => setPending({ ...change, runtime: '' })}>
                {t('自动查找', 'Use automatic discovery')}
              </button>
            </div>
          </>
        )}
        {action === 'removeTool' && (
          <p>{t('仅从配置中移除，不删除磁盘文件。', 'Remove from configuration only. Files stay on disk.')}</p>
        )}
        {action === 'checkTool' ? (
          <p>
            {t(
              '仅对可信程序运行 --version。不会调用模型。',
              'Run --version only on a trusted executable. No model will be called.',
            )}
          </p>
        ) : (
          <>
            <p>
              {t(
                '更改可能影响关联的 Agent。工具或 Node 变化后需重新审批。',
                'Changes may affect linked Agents. Tool or Node changes require reapproval.',
              )}
            </p>
            {affected.size > 0 && <p>Agent · {[...affected].join(', ')}</p>}
          </>
        )}
        <div className="rd-actions">
          <button
            type="button"
            className="rd-primary"
            disabled={change.action === 'repairTool' && !change.replacement.trim()}
            onClick={() => refresh(change)}
          >
            {t('确认', 'Confirm')}
          </button>
          <button type="button" onClick={() => setPending(undefined)}>
            {t('取消', 'Cancel')}
          </button>
        </div>
      </div>
    )
  }
  function tool(item: Item) {
    const { path, fingerprint, state } = item
    const pin = { path, fingerprint }
    return (
      <div className="tm-item" key={path}>
        <div className="rd-line">
          <strong>{item.name}</strong>
          {item.version} <span data-ready={state === 'ready'}>{states[state]}</span>
          {item.preferred && <b>{t('默认', 'Default')}</b>}
          {item.manual ? t('手动添加', 'Manual') : t('自动发现', 'Discovered')}
        </div>
        <code>{path}</code>
        <div>
          {t('指纹', 'Fingerprint')} <code>{fingerprint || '—'}</code>
        </div>
        <div>
          Node · <code>{item.runtime || t('自动', 'Automatic')}</code>
        </div>
        {item.runtimeFingerprint && (
          <div>
            {t('Node 指纹', 'Node fingerprint')} <code>{item.runtimeFingerprint}</code>
          </div>
        )}
        {item.agents.length > 0 && <div>Agent · {item.agents.join(', ')}</div>}
        <div className="rd-actions">
          <button
            type="button"
            disabled={state !== 'ready' && state !== 'failed'}
            onClick={() => review({ ...pin, action: 'checkTool' })}
          >
            {labels.checkTool}
          </button>
          {!item.preferred && (
            <button type="button" disabled={state !== 'ready'} onClick={() => review({ ...pin, action: 'preferTool' })}>
              {labels.preferTool}
            </button>
          )}
          <button type="button" onClick={() => review({ ...pin, action: 'setRuntime', runtime: item.runtime ?? '' })}>
            {labels.setRuntime}
          </button>
          <button type="button" onClick={() => review({ ...pin, action: 'repairTool', replacement: path })}>
            {labels.repairTool}
          </button>
          <button type="button" className="rd-danger" onClick={() => review({ action: 'removeTool', path })}>
            {labels.removeTool}
          </button>
        </div>
        {pending?.path === path && pending.action !== 'bindTool' && confirmation(pending)}
      </div>
    )
  }
  return (
    <section className="tm-manager">
      <h2>{t('本机工具', 'Local tools')}</h2>
      <fieldset disabled={busy}>
        <div className="rd-line">
          <button type="button" onClick={() => refresh({ action: 'catalog' })}>
            {t('重新检测', 'Scan again')}
          </button>
          {browse(true, setPath)}
          {browse(false, setPath)}
        </div>
        <label>
          {t('目录或工具文件路径', 'Directory or tool file path')}
          <input value={path} onChange={(e) => setPath(e.target.value)} />
        </label>
        <button
          type="button"
          className="rd-primary"
          disabled={!path.trim()}
          onClick={() => refresh({ action: 'addTool', path })}
        >
          {t('添加', 'Add')}
        </button>
        {catalog && (
          <>
            {catalog.directories.length > 0 && <h3>{t('搜索目录', 'Search directories')}</h3>}
            {catalog.directories.map((dir) => (
              <div key={dir} className="tm-item">
                <div className="rd-line">
                  <code>{dir}</code>
                  <button type="button" onClick={() => review({ action: 'removeTool', path: dir })}>
                    {labels.removeTool}
                  </button>
                </div>
                {pending?.action === 'removeTool' && pending.path === dir && confirmation(pending)}
              </div>
            ))}
            <h3>{t('工具版本', 'Tool versions')}</h3>
            {catalog.items.length ? catalog.items.map(tool) : <p>{t('未检测到工具', 'No tools detected')}</p>}
            <h3>{t('账号绑定', 'Account bindings')}</h3>
            {!catalog.accounts.length && <p>{t('尚未发现账号。', 'No accounts discovered yet.')}</p>}
            {catalog.accounts.map((account) => {
              const options = catalog.items.filter((item) => item.name === account.engine)
              const editing = pending?.action === 'bindTool' && pending.id === account.id
              return (
                <div key={account.id} className="tm-item">
                  <label>
                    {account.name} · {account.engine}
                    <select
                      value={editing ? pending.path : (account.path ?? '')}
                      onChange={(e) => review({ action: 'bindTool', id: account.id, path: e.target.value })}
                    >
                      <option value="">{t('跟随默认', 'Use default')}</option>
                      {account.path && !options.some((i) => i.path === account.path) && (
                        <option disabled value={account.path}>
                          {account.path} · {states.missing}
                        </option>
                      )}
                      {options.map((i) => (
                        <option key={i.path} value={i.path} disabled={i.state !== 'ready'}>
                          {i.path} · {i.version || states[i.state]}
                        </option>
                      ))}
                    </select>
                  </label>
                  {editing && confirmation(pending)}
                </div>
              )
            })}
          </>
        )}
      </fieldset>
      <div className="tm-feedback" role="status">
        {busy ? t('处理中…', 'Working…') : problem ? null : notice}
        {problem && (
          <div role="alert">
            {errors[problem] ?? t('操作失败。请重新检测后重试。', 'Operation failed. Scan again and retry.')}
          </div>
        )}
      </div>
    </section>
  )
}
