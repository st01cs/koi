import { useEffect, useState } from 'react'
import { z } from 'zod'
import { Connections } from './Connections.tsx'

const schema = z.object({
  step: z.int(),
  stable: z.boolean(),
  login: z.boolean(),
  mode: z.enum(['background', 'app', 'check']),
  blocked: z.boolean(),
})
type Options = z.infer<typeof schema>
type Props = {
  zh: boolean
  call: (input: unknown) => Promise<unknown>
  pair: (input: unknown) => Promise<unknown>
  refresh: () => void
  discovery: React.ReactNode
  settings: boolean
}
export function Setup({ zh, call, pair, refresh, discovery, settings }: Props) {
  const t = (a: string, b: string) => (zh ? a : b)
  const [info, update] = useState<Options>()
  const [error, fail] = useState(false),
    [busy, wait] = useState(false),
    [login, setLogin] = useState(false),
    [mode, setMode] = useState<Options['mode']>('check')
  useEffect(() => {
    let mounted = true
    call({ action: 'status' })
      .then((raw) => {
        if (!mounted) return
        const data = schema.parse(raw)
        update(data)
        setLogin(data.step === 6 ? data.login : data.stable)
        setMode(data.mode)
      })
      .catch(() => {
        if (mounted) fail(true)
      })
    return () => {
      mounted = false
    }
  }, [call])
  async function send(input: unknown) {
    wait(true)
    fail(false)
    try {
      const next = schema.parse(await call(input))
      update(next)
      if (next.step === 6) {
        setMode(next.mode)
        setLogin(next.login)
        refresh()
      }
    } catch {
      fail(true)
    } finally {
      wait(false)
    }
  }
  const step = info?.step ?? 0
  const titles = [
    t('欢迎使用 koi Runner', 'Welcome to koi Runner'),
    t('检查本机环境', 'Check this Mac'),
    t('发现工具', 'Find tools'),
    t('连接空间', 'Connect a space'),
    t('运行策略', 'Run policy'),
    t('确认设置', 'Review settings'),
    t('启动与运行', 'Startup and execution'),
  ]
  const policy = (
    <>
      <label>
        {t('服务运行方式', 'Service mode')}
        <select
          value={mode}
          onChange={(e) => {
            const choice = schema.shape.mode.parse(e.target.value)
            setMode(choice)
            if (choice === 'app') setLogin(false)
          }}
        >
          <option value="check">{t('仅配置检查，不接单', 'Check only. No intake.')}</option>
          <option value="app">{t('仅应用运行期间', 'Only while the app runs')}</option>
          <option value="background">{t('后台常驻', 'Background service')}</option>
        </select>
        <p>
          {mode === 'app'
            ? t(
                '退出时等待运行结束并停止服务。异常退出后最多 10 秒停止接单。',
                'Quitting drains work and stops the service. After a crash, intake expires within 10 seconds.',
              )
            : t('执行仍须逐项授权。', 'Execution still requires approval.')}
        </p>
      </label>
      <label>
        <input
          type="checkbox"
          disabled={!info?.stable || mode === 'app'}
          checked={login}
          onChange={(e) => setLogin(e.target.checked)}
        />
        {t('登录时启动', 'Start at login')}
      </label>
      {!info?.stable && (
        <p>
          {t(
            '开发临时目录不注册登录启动。请先移至应用程序目录。',
            'Login startup requires a stable installation in Applications.',
          )}
        </p>
      )}
    </>
  )
  return (
    <section aria-busy={busy}>
      {error && <p role="alert">{t('无法确认设置，请重试。', 'Could not confirm settings. Try again.')}</p>}
      {info && (
        <>
          <strong>
            {step < 6 && `${step + 1} / 6 · `}
            {titles[step]}
          </strong>
          {info.blocked ? (
            <>
              <p>
                {t(
                  '服务反复异常退出，已禁止接单。修复后进入仅检查模式。',
                  'Repeated service exits blocked intake. Repair returns to check-only mode.',
                )}
              </p>
              <button type="button" disabled={busy} onClick={() => send({ action: 'repair' })}>
                {t('修复启动状态', 'Repair startup')}
              </button>
            </>
          ) : (
            <>
              {step === 0 && (
                <p>
                  {t(
                    '先检查本机，再决定是否配对。不会自动安装或调用任何工具。',
                    'Inspect this Mac before pairing. No tools are installed or invoked automatically.',
                  )}
                </p>
              )}
              {step === 1 && (
                <p>
                  {t(
                    '本机服务和本地存储已连接。凭证访问和系统验证将在需要时请求。',
                    'Local service and storage connected. Credential access and authentication are requested when needed.',
                  )}
                </p>
              )}
              {step === 2 && discovery}
              {step === 3 && <Connections zh={zh} call={pair} />}
              {(step === 4 || (settings && step === 6)) && policy}
              {step === 5 && (
                <p>
                  {mode === 'app'
                    ? t('仅应用运行期间', 'Only while the app runs')
                    : mode === 'background'
                      ? t(
                          '连接平台，仅执行本机已授权的任务',
                          'Connect to the platform. Only locally authorized tasks can run.',
                        )
                      : t('仅配置检查，不接单', 'Check only. No intake.')}{' '}
                  · {login ? t('登录启动', 'Start at login') : t('手动启动', 'Manual startup')}
                </p>
              )}
              <div className="rd-actions">
                {step > 0 && step < 6 && (
                  <button type="button" disabled={busy} onClick={() => send({ action: 'step', step: step - 1 })}>
                    {t('上一步', 'Back')}
                  </button>
                )}
                {step < 5 ? (
                  <button type="button" disabled={busy} onClick={() => send({ action: 'step', step: step + 1 })}>
                    {step === 3 ? t('继续或跳过配对', 'Continue or skip pairing') : t('下一步', 'Next')}
                  </button>
                ) : (
                  <button type="button" disabled={busy} onClick={() => send({ action: 'configure', mode, login })}>
                    {t('保存设置', 'Save settings')}
                  </button>
                )}
              </div>
            </>
          )}
        </>
      )}
    </section>
  )
}
