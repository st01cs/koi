import { ArrowLeft, ChevronRight, RefreshCw, Terminal } from 'lucide-react'
import { useState } from 'react'
import type { z } from 'zod'
import type { onboarding } from '../../../../packages/operations/onboarding.ts'
import type { AttachResult as Result, Project } from '../../../../packages/sdk/index.ts'
import type { BotPanelProps } from '../bots/panel.ts'
import { idempotencyKey } from '../idempotency.ts'
import { Modal, Notice, useAction } from '../ui.tsx'
import { Connect, RunnerLabel, time, useProfileStatus } from './controls.tsx'
import { Capabilities, Checks, LiveTest, WorkStatus } from './diagnostics.tsx'
import { Environment, canMap, ScopeSummary } from './Environment.tsx'
import { initialChoice, mapping } from './scope.ts'
import {
  attached,
  available,
  chooseRunner,
  confirmProfile,
  type GrantRequest,
  type Onboarding,
  type Step,
} from './model.ts'

type Props = BotPanelProps & {
  data: Onboarding
  initial: Step
  projects: Project[]
  request: GrantRequest | undefined
  reload: () => void
  close: () => void
  advanced: () => void
}
export default function Wizard({
  data,
  bot,
  t,
  client,
  project,
  projects,
  initial,
  request,
  reload,
  close,
  advanced,
  go,
  admin,
}: Props) {
  const action = useAction()
  const [step, setStep] = useState(initial)
  const [result, setResult] = useState<Result>()
  const [review, setReview] = useState(request?.scope)
  const [policy, setPolicy] = useState<'follow' | 'fixed' | 'auto'>(review?.policy ?? 'follow')
  const [choice, setChoice] = useState(() => initialChoice(project, review))
  const [background, setBackground] = useState(choice.intent !== 'chat' && !!review?.background)
  const [dailyRuns, setDailyRuns] = useState(String(review?.dailyRuns ?? 20))
  const [consent, setConsent] = useState(false)
  const workspace = client.workspace
  // A resumed request must keep the original distinction between the default limit and an explicit 20.
  const defaultLimit = review?.background && review.dailyRuns === undefined && dailyRuns === '20'
  const scope = { ...mapping(choice), background, ...(background && !defaultLimit && { dailyRuns: Number(dailyRuns) }) }
  const path = `/bots/${bot.id}/onboarding`
  const runner = step.step !== 1 ? data.devices.find((d) => d.id === step.runnerId) : undefined
  const valid = runner && canMap({ choice, d: runner, project, projects, workspace })
  const profile =
    step.step === 3
      ? runner?.report?.profiles?.find((p) => p.key === step.profile && p.fingerprint === step.fingerprint)
      : undefined
  const link = data.links.find((l) => l.runnerId === runner?.id)
  const completed = result && 'agentId' in result ? data.agents.find((a) => a.agentId === result.agentId) : undefined
  const headings = [t('选择 Runner', 'Runner'), t('选择 Agent', 'Agent'), t('确认接入', 'Confirm')]
  const linked = (id: string) => data.links.some((l) => l.runnerId === id)
  const devices = data.devices
    .filter((d) => !d.revoked && (d.owned || d.purpose === 'shared'))
    .sort((a, b) => Number(linked(b.id)) - Number(linked(a.id)))
  const store = (next: Step | null) => client.v2('PUT', path + '/draft', next ?? { clear: true }, idempotencyKey())
  function move(next: Step) {
    void action.run(async () => {
      await store(next)
      setConsent(false)
      setReview(undefined)
      setChoice(initialChoice(project))
      setDailyRuns('20')
      setBackground(false)
      setPolicy('follow')
      setStep(next)
      try {
        if (step.step === 1 && next.step !== 1)
          await client.v2('PATCH', `/devices/${next.runnerId}`, { action: 'scan' }, idempotencyKey())
      } finally {
        reload()
      }
    })
  }
  function leave(discard = false, manual = false) {
    if (result) {
      close()
      return
    }
    void action.run(async () => {
      await store(
        discard ? null : step.step === 3 && !step.name.trim() ? { ...step, name: profile?.name ?? 'Agent' } : step,
      )
      close()
      if (manual) advanced()
    })
  }
  function submit(f: FormData) {
    if (step.step !== 3 || !runner || !profile || !valid || !consent) return
    const body: z.infer<typeof onboarding> = {
      runnerId: runner.id,
      profile: profile.key,
      fingerprint: step.fingerprint,
      name: step.name,
      policy,
      ...(policy === 'fixed' && { model: String(f.get('model')) }),
      makeDefault: f.has('makeDefault'),
      consent,
      ...scope,
    }
    void action.run(async () => {
      try {
        await store(step)
        if (!link) await client.linkRunner(bot.id, runner.id, idempotencyKey())
        const response = await client.attachAgent(bot.id, body, idempotencyKey())
        setResult(response)
      } finally {
        setConsent(false)
        reload()
      }
    })
  }
  const status = useProfileStatus()
  return (
    <Modal
      title={`${t('添加 Agent', 'Add Agent')} · ${bot.name}`}
      kind="r-wizard"
      id="agent-wizard"
      close={() => (action.error ? close() : leave())}
    >
      <div className="w-stack r-page">
        {!result && (
          <ol className="r-steps">
            {headings.map((label, i) => (
              <li key={label} aria-current={step.step === i + 1 ? 'step' : undefined} data-past={step.step > i + 1}>
                <b>{i + 1}</b>
                {label}
              </li>
            ))}
          </ol>
        )}
        {result ? (
          <section className="w-stack" data-testid={'pending' in result ? 'agent-pending' : 'agent-complete'}>
            {'pending' in result ? (
              <>
                <h3>{t('等待授权', 'Awaiting approval')}</h3>
                <ScopeSummary source={result.request.scope} projects={projects} />
                <p>
                  {t(
                    '请授权人在空间设置的 Runner 详情中审批，获批后恢复草稿并重新确认。申请到期时间',
                    'Ask the approvers to review Runner settings. Resume your draft and confirm after approval. Expires',
                  )}{' '}
                  {time(result.request.expiresAt)}
                </p>
              </>
            ) : (
              <>
                <h3>
                  {completed?.name} · {result.created ? t('已接入', 'Connected') : t('已存在', 'Already connected')}
                </h3>
                {completed ? (
                  <>
                    <Checks agent={completed} d={runner} />
                    <WorkStatus agent={completed} projects={projects} />
                    <Capabilities agent={completed} />
                    <LiveTest agent={completed} d={runner} bot={bot} client={client} />
                  </>
                ) : (
                  <button className="w-btn" type="button" onClick={reload}>
                    {t('刷新检查结果', 'Refresh checks')}
                  </button>
                )}
                {bot.state !== 'active' && (
                  <p>
                    {t(
                      'Bot 尚未启用。接入不会自动启用 Bot。',
                      'This Bot is inactive. Adding an Agent does not enable it.',
                    )}
                  </p>
                )}
                <div className="w-row wrap">
                  {bot.state === 'active' && (
                    <button type="button" className="w-btn" onClick={() => go({ botTab: 'chat' })}>
                      {t('开始聊天', 'Start chat')}
                    </button>
                  )}
                  <button
                    className="w-btn"
                    type="button"
                    onClick={() => go({ botTab: bot.state === 'active' ? 'home' : 'overview' })}
                  >
                    {bot.state === 'active'
                      ? t('检查 Bot Home', 'Inspect Bot Home')
                      : t('检查 Bot 状态', 'Review Bot status')}
                  </button>
                </div>
              </>
            )}
            <button type="button" data-testid="agent-done" className="w-btn primary" onClick={close}>
              {t('完成', 'Done')}
            </button>
          </section>
        ) : (
          <>
            {step.step === 1 && (
              <div data-testid="wizard-step-1" className="w-stack">
                <div className="w-row wrap">
                  <h3 className="w-grow">{t('在哪台设备上运行？', 'Where should this Agent run?')}</h3>
                  <button className="w-btn flat" type="button" onClick={reload}>
                    <RefreshCw size={14} />
                    {t('刷新', 'Refresh')}
                  </button>
                </div>
                {devices.map((d) => (
                  <button
                    type="button"
                    key={d.id}
                    data-testid={`runner-pick-${d.id}`}
                    disabled={action.busy || !available(d)}
                    className="r-choice"
                    onClick={() => move(chooseRunner(d, data.agents))}
                  >
                    <RunnerLabel d={d} />
                    <span>
                      {linked(d.id)
                        ? t('已关联', 'Linked')
                        : d.owned
                          ? t('我的设备', 'My device')
                          : t('共享', 'Shared')}
                    </span>
                    <ChevronRight size={16} />
                  </button>
                ))}
                {!devices.some(available) && (
                  <p className="r-note">
                    {t(
                      '已配对的 Runner 离线时，请在设备上运行 koi-runner run 并保持终端打开。也可以在下方连接新设备。',
                      'If a paired Runner is offline, run koi-runner run on the device and keep the terminal open. Or connect a new device below.',
                    )}
                  </p>
                )}
                <Connect {...{ client, reload, devices, admin }} />
              </div>
            )}
            {step.step === 2 && (
              <div data-testid="wizard-step-2" className="w-stack">
                {runner ? (
                  <>
                    <div className="w-row wrap">
                      <RunnerLabel d={runner} />
                      <button
                        type="button"
                        data-testid="profile-refresh"
                        className="w-btn"
                        disabled={action.busy}
                        onClick={() =>
                          void action.run(async () => {
                            try {
                              await client.v2('PATCH', `/devices/${runner.id}`, { action: 'scan' }, idempotencyKey())
                            } finally {
                              reload()
                            }
                          })
                        }
                      >
                        <RefreshCw size={14} />
                        {runner.scanRequested ? t('等待扫描', 'Scanning') : t('刷新发现', 'Refresh')}
                      </button>
                    </div>
                    <small>
                      {t('上次检查', 'Last scan')} {time(runner.report?.scannedAt)} ·{' '}
                      {t('扫描不调用模型', 'Scans do not call a model')}
                    </small>
                    {!available(runner) && (
                      <p className="r-note">
                        {runner.paired && !runner.online
                          ? t(
                              'Runner 已离线。请在设备上运行 koi-runner run 并保持终端打开，扫描结果会自动更新。',
                              'Runner offline. Run koi-runner run on the device and keep the terminal open. Results will refresh automatically.',
                            )
                          : t(
                              '设备不可用。请先重新连接或恢复接单。',
                              'Reconnect or resume the Runner before proceeding.',
                            )}
                      </p>
                    )}
                    {runner.report?.profiles?.map((p) => {
                      const agent = attached(data.agents, runner.id, p)
                      const changed = agent?.reason === 'PROFILE_CHANGED'
                      return (
                        <button
                          type="button"
                          className="r-choice"
                          key={p.key}
                          data-testid={`profile-pick-${p.key}`}
                          disabled={action.busy || !available(runner) || p.status !== 'ready' || !!agent}
                          onClick={() => move(confirmProfile(runner.id, p, agent?.name))}
                        >
                          <span className="r-identity">
                            <span className="r-symbol">
                              <Terminal size={18} />
                            </span>
                            <span>
                              <strong>{p.name}</strong>
                              <small>
                                {p.engine} {p.version} · {p.auth} · {p.model ?? t('本机默认', 'Local default')}
                              </small>
                            </span>
                          </span>
                          <span>
                            {changed
                              ? t('配置有变，请解除旧 Agent 后重新接入', 'Profile changed. Detach the old Agent first.')
                              : agent
                                ? t('已接入', 'Connected')
                                : status[p.status]}
                          </span>
                          <ChevronRight size={16} />
                        </button>
                      )
                    })}
                    {available(runner) && !runner.report?.profiles?.length && (
                      <p className="r-note">
                        {t(
                          '上次扫描未发现工具。请确认设备上已安装 Codex CLI、Claude Code、Gemini CLI 或 OpenCode。运行 koi-runner scan 查看本机结果。网页重扫需要 Runner 保持在线。',
                          'The last scan found no tools. Check that Codex CLI, Claude Code, Gemini CLI or OpenCode is installed. Run koi-runner scan locally. Web refresh requires a running Runner.',
                        )}
                      </p>
                    )}
                    {!link && runner.owned && (
                      <button
                        type="button"
                        className="w-btn"
                        disabled={action.busy}
                        onClick={() =>
                          void action.run(async () => {
                            await client.v2(
                              'POST',
                              `/bots/${bot.id}/runners`,
                              { runnerId: runner.id },
                              idempotencyKey(),
                            )
                            reload()
                          })
                        }
                      >
                        {t('仅关联此 Runner，不授权执行', 'Link Runner without granting execution')}
                      </button>
                    )}
                    <button className="w-btn flat" type="button" onClick={() => leave(false, true)}>
                      {t('高级手动配置', 'Advanced manual setup')}
                    </button>
                  </>
                ) : (
                  <p>{t('设备已不可见，请返回重选。', 'Device no longer visible. Go back and choose again.')}</p>
                )}
              </div>
            )}
            {step.step === 3 && (
              <form
                id="r-confirm"
                data-testid="wizard-step-3"
                className="w-stack"
                onSubmit={(e) => {
                  e.preventDefault()
                  submit(new FormData(e.currentTarget))
                }}
              >
                {runner && available(runner) && profile?.status === 'ready' ? (
                  <>
                    <div className="r-card w-stack">
                      <RunnerLabel d={runner} />
                      <div>
                        <strong>{profile.name}</strong> · {profile.engine} {profile.version} ·{' '}
                        {profile.auth === 'local'
                          ? t('本机登录', 'Local sign-in')
                          : t('设备上的 API 密钥', 'Local API key')}
                        <small>
                          {status.ready} · {time(runner.report?.scannedAt)}
                        </small>
                      </div>
                    </div>
                    {review && (
                      <p className="r-note">
                        {t(
                          '已恢复申请。请重新核对，修改范围需重新审批。',
                          'Request restored. Review the scope. Changes require new approval.',
                        )}
                      </p>
                    )}
                    <Environment
                      {...{ project, projects, workspace, d: runner, choice }}
                      change={(next) => {
                        setChoice(next)
                        if (next.intent === 'chat') setBackground(false)
                        setConsent(false)
                      }}
                    />
                    <div className="r-fields">
                      <label>
                        {t('Agent 名称', 'Agent name')}
                        <input
                          data-testid="agent-name"
                          required
                          maxLength={100}
                          value={step.name}
                          onChange={(e) => setStep({ ...step, name: e.target.value })}
                        />
                      </label>
                      <label>
                        {t('模型策略', 'Model policy')}
                        <select
                          value={policy}
                          onChange={(e) => {
                            setPolicy(e.target.value as typeof policy)
                            setConsent(false)
                          }}
                        >
                          <option value="follow">
                            {t('跟随设备', 'Follow device')} · {profile.model ?? t('默认', 'Default')}
                          </option>
                          <option value="fixed">{t('指定模型', 'Fixed model')}</option>
                          <option value="auto">{t('自动', 'Automatic')}</option>
                        </select>
                      </label>
                    </div>
                    {policy === 'fixed' && (
                      <label>
                        {t('模型名称', 'Model name')}
                        <input
                          required
                          name="model"
                          onChange={() => setConsent(false)}
                          maxLength={150}
                          defaultValue={review?.model ?? profile.model}
                        />
                      </label>
                    )}
                    <label className="w-row">
                      <input
                        type="checkbox"
                        name="makeDefault"
                        data-testid="agent-make-default"
                        defaultChecked={!data.agents.length}
                      />
                      {t('设为此 Bot 的默认 Agent', 'Make this the default Agent for this Bot')}
                    </label>
                    <label className="w-row">
                      <input
                        type="checkbox"
                        data-testid="agent-background"
                        checked={background}
                        onChange={(e) => {
                          setConsent(false)
                          setBackground(e.target.checked)
                        }}
                      />
                      {t('允许后台调用', 'Allow background runs')}
                    </label>
                    {background && (
                      <label>
                        {t('每日执行上限', 'Daily run limit')}
                        <input
                          type="number"
                          min="1"
                          max="100000"
                          required
                          name="dailyRuns"
                          data-testid="agent-daily-runs"
                          value={dailyRuns}
                          onChange={(e) => {
                            setConsent(false)
                            setDailyRuns(e.target.value)
                          }}
                        />
                      </label>
                    )}
                    <ScopeSummary source={scope} projects={projects} />
                    <label className="w-row r-note">
                      <input
                        type="checkbox"
                        required
                        data-testid="agent-consent"
                        disabled={!valid}
                        checked={consent && !!valid}
                        onChange={(e) => setConsent(e.target.checked)}
                      />
                      <span>
                        {t(
                          `同意 ${bot.name} 在上述范围内使用 ${runner.name} 上的 ${profile.name}。`,
                          `Allow ${bot.name} to use ${profile.name} on ${runner.name} within this scope.`,
                        )}
                        <small>
                          {t(
                            '仅申请所选范围，其他授权人须单独批准。',
                            'Other owners approve their own grants separately.',
                          )}
                        </small>
                      </span>
                    </label>
                  </>
                ) : (
                  <p className="r-note" role="alert">
                    {t(
                      '设备或账号配置已变化。请返回重新扫描和确认。',
                      'The device or account changed. Go back, rescan and confirm again.',
                    )}
                  </p>
                )}
                <small>
                  {t(
                    '草稿仅保留设备、账号和名称。授权范围以提交的申请为准。',
                    'Drafts keep the device, account and name. Only submitted requests retain the scope.',
                  )}
                </small>
              </form>
            )}
            <Notice error={action.error} retry={reload} />
            <div className="r-footer w-row wrap">
              {step.step !== 1 && (
                <button
                  type="button"
                  className="w-btn"
                  data-testid="wizard-back"
                  disabled={action.busy}
                  onClick={() => move(step.step === 3 ? { step: 2, runnerId: step.runnerId } : { step: 1 })}
                >
                  <ArrowLeft size={14} />
                  {t('上一步', 'Back')}
                </button>
              )}
              <button
                type="button"
                className="w-btn flat"
                data-testid="wizard-cancel"
                disabled={action.busy}
                onClick={() => leave(true)}
              >
                {t('取消', 'Discard')}
              </button>
              <span className="w-grow" />
              <button
                type="button"
                className="w-btn"
                data-testid="wizard-close"
                disabled={action.busy}
                onClick={() => leave()}
              >
                {t('保存草稿', 'Save draft')}
              </button>
              {step.step === 3 && (
                <button
                  type="submit"
                  form="r-confirm"
                  className="w-btn primary"
                  data-testid="agent-confirm"
                  disabled={
                    action.busy || !consent || !valid || !runner || !available(runner) || profile?.status !== 'ready'
                  }
                >
                  {(runner?.owned && (choice.intent === 'chat' || admin)) || review
                    ? t('确认接入', 'Confirm')
                    : t('提交申请', 'Submit request')}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
